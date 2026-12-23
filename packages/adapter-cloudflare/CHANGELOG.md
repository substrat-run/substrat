# @substrat-run/adapter-cloudflare

## 0.283.0

### Patch Changes

- 65fe18a: A scope's pending platform requests are read by a partial index, so a scope with a long history of settled ones no longer scans it on every drain, request and sweep report. Existing scopes get the index on their next wake.
  - @substrat-run/kernel@0.283.0

## 0.282.0

### Patch Changes

- 9c5d997: A promote review asks for exactly what the promote refuses, and names each Durable Object class added or removed.
- Updated dependencies [9c5d997]
  - @substrat-run/contracts@0.274.0
  - @substrat-run/kernel@0.282.0

## 0.281.0

### Patch Changes

- 1b1c0b2: Reaping a tenant, or an app past its retention, releases its hostnames and custom domains. They stayed `active` in the directory.
- Updated dependencies [1b1c0b2]
  - @substrat-run/kernel@0.281.0

## 0.280.0

### Patch Changes

- Updated dependencies [c6125f0]
  - @substrat-run/contracts@0.273.0
  - @substrat-run/kernel@0.280.0

## 0.279.0

### Patch Changes

- 36d51d9: A copy of a scope that keeps taking writes completes, also when a table has a unique index on an expression or when rows are rewritten faster than the copy catches up. The scope's own code reads the copy, so rebuild an app to get this. A copy that is still refused says why and what to do.
  - @substrat-run/kernel@0.279.0

## 0.278.0

### Minor Changes

- c580b71: Staff can stop the directory's dual-write, its backfill and its comparison at once, without waiting for the directory object to be rebuilt.

### Patch Changes

- 435f2ce: A directory object's tombstone prune deletes by key, so an apply no longer reads the whole version table on Cloudflare.
- Updated dependencies [c580b71]
  - @substrat-run/contracts@0.272.0
  - @substrat-run/kernel@0.278.0

## 0.277.0

### Minor Changes

- 79e4d4a: A tenant whose directory is cut over takes, lists and prunes its daily meter readings in its own object, the twentieth family (K-68). The pass takes the day in the directory over every other tenant and asks each cut-over tenant's object for its row. A later pass of the day asks again for a row still outstanding. The kernel adds `recordPassMeterDayRow`, `pruneTenantMeterDayRows` and `billingRollupHorizon`, and `recordMeterDayRows` and `pruneMeterDayRows` take the tenants another store handles. Off until `DIRECTORY_CUTOVER` is on.
- 8658819: A tenant whose scopes are cut over to its own directory object (K-68) now has its sign-in delivery holds judged there, in one unit with the scope's row; after each flip, deliveries record no sign-in for the window a delivery can outlive.

### Patch Changes

- Updated dependencies [79e4d4a]
- Updated dependencies [ca03b79]
  - @substrat-run/kernel@0.277.0
  - @substrat-run/contracts@0.271.0

## 0.276.0

### Minor Changes

- 1c1f8b2: The install catalog marks a plugin (D-84): a push whose model declares `plugin: true` records `plugin` on the app's registry row, and the tenant plane's `listCatalog` carries it. Behind `PLUGIN_CATALOG_HOST_FILTER=on` on the dashboard, off by default, a team's New-app catalog lists a plugin only where an active install offers every contract it uses, as the install preflight plans it.

### Patch Changes

- da1c432: A directory object's mirror apply no longer reads a table whole: a hostname's release finds its crossing by an index, and a row's update no longer assigns its own key, which made the registry check every tenant.
- Updated dependencies [63567b2]
- Updated dependencies [da1c432]
- Updated dependencies [1c1f8b2]
  - @substrat-run/contracts@0.270.0
  - @substrat-run/kernel@0.276.0

## 0.275.0

### Minor Changes

- 4e16fa6: A retention for version archive scripts, switched off: with `ARCHIVE_SCRIPT_RETENTION=delete` the control plane's scheduled pass deletes a bounded number of archive scripts per pass that nothing runs or names (`archiveScriptDeleteRefusal`): never one production, an earlier major, a live scope, an environment or an unfinished copy uses, none younger than 14 days, and none of the last five versions a channel was promoted to. `report` logs what it would delete. The version is kept and marked `bundlePrunedAt` (`HostAdmin.markVersionBundlePruned`, a directory column on both hosts, audited as `pruneVersionBundle`; the directory refuses a bind onto a marked version, and `HostAdmin.clearVersionBundlePruned` takes a mark back when a hold read after it still needs the script, audited as `unpruneVersionBundle`), and a promote, backout, serve, bind or preview of it is refused with a 409 that asks for a push. A push whose registration fails now deletes the script it uploaded unless a version records it.
- 7c81c11: K-68 step 3f (B2): behind `DIRECTORY_TENANT_CLAIMS=registry`, off by default, the directory registry decides a tenant's creation (it leases the id and slug before the row is written and confirms them after) and its removal (it tombstones the id and frees the slug before a reap empties the rows).
- 98bd6ec: The fleet's connection list can read a stream from the tenant objects to the lake, dated, behind `DIRECTORY_CONNECTIONS_LAKE=on` (the send) and `DIRECTORY_FLEET_LISTS=registry` (the read) (K-68 3f, B3).
- 3000ec6: The fleet's scope list can be read from the apps' install indexes, dated, behind `DIRECTORY_FLEET_LISTS=registry` (K-68 3f, B3).

### Patch Changes

- Updated dependencies [4e16fa6]
- Updated dependencies [98bd6ec]
- Updated dependencies [3000ec6]
  - @substrat-run/contracts@0.269.0
  - @substrat-run/kernel@0.275.0

## 0.274.0

### Minor Changes

- 489f482: With bundle admission enforced, a published version's admission rests on how it was made (owner decision 2026-12-21): a release the platform built from a source revision is admitted, listed app or not, and may serve a listed app's prod; any other release waits for staff to approve its exact bytes, whoever owns the app, and a version with no digest of its bytes is admitted by nobody. `publishedAdmission`, `versionAdmissionBasis` and `PLATFORM_BUILD_ADMISSION_NOTE` are new in contracts. With the switch off nothing changes.
- e9c85d9: D-88's hard cap at the free allowance, switched off: with `BILLING_ALLOWANCE_PAUSE=on` (`billingAllowancePause`), a team with no card on file whose month reaches its allowance has its background work paused until a card is added, staff clear it or the month turns. `HostAdmin.setBackgroundPause` writes `tenants.background_paused_until` onto every tenant the payer pays for (a directory column on both hosts), and a tenant provisioned under a paused team is paused too. The control plane's connector sweeps, its scheduled runs and inbound mail delivery skip a paused tenant and leave the work due (`backgroundPauseReader`); mail is still accepted and kept. The owners are mailed once (`pause`), and the allowance read carries `backgroundPause`. Apps keep serving and nothing is deleted.
- a663d11: D-88's hard cap reaches a hosted app's own scopes: the tenant's background pause rides the lifecycle delivered to each scope (`ScopeLifecycle.pausedUntil`, a change of the pause moving the tenant's revision so the heal sweep delivers it). While it lasts, a CP-less scope runs no background work (its retries, jobs and container passes, its schedules, its freshness checks and its sweeper's pass are held as a suspended scope's are, and left due) and refuses a caller's writes (`ctx.sql` writes and the effecting verbs, `forbidden` with reason `payment_required`) while answering its reads. The lapse is judged by the scope's own clock. Nothing is deleted, and a deployment from before the field runs as it did.
- 78e4587: The egress gate is exported from its own `./egress-gate` subpath, so the platform's egress worker can deploy it without the rest of the adapter.
- 0abc9ce: One install index per app (`AppInstallIndexDO`), fed by each tenant's directory object from its alarm, at most every four minutes and only after a write. Where `DIRECTORY_INSTALL_INDEX_READS` is on, the directory answers one app's installs across tenants, the scope types they hold and a promote's reconcile count from it (K-68 step 3f).
- 3919acb: K-70: the admin log is pruned only row by row, each row's sealed archive read back from the lake, opened and matched against the directory's own row first; the census proves the admin log the same way.
- 0789a64: A tenant whose directory is cut over keeps K-82's rollback copy positions and its support grants first in its own object, the nineteenth family (K-68). The kernel's `giveSupportGrant` and `openSupportRead` take the app's owner from a store that does not hold the app's row (`appOwnerIn`, `AppOwnerOf`). Off until `DIRECTORY_CUTOVER` is on.
- 36b724a: A tenant's meter can be read on its due-work object's first alarm of a UTC day (K-69), beside the pass's daily snapshot, and `GET /meters/days/compare` sums the two per day. Behind `METER_ON_WAKE`, on in TEST only.
- 10a7313: An install whose use of a contract acts as the person holds the offer's keys only for a person, never as itself (D-89 part C). Its contract binding names the contracts its running version uses so (`person`). The offering install marks each one beside its bound marker (`bound-person:`) and seats none of their keys for the app. Neither scope host's door admits the app to those operations on its own call or a delivery, and the checker and the peer status read do not count the keys as the app's. A person's call through the install still reaches them. An app that takes its people from another app may now offer contracts too: its door takes its master's call through an offer, with the keys passed on as `bound`, and `devPeople` does the same locally.
- 61d6764: K-68 step 3f (B3): the registry's tenant summary carries when a tenant entered `deleting`, and with `fleetListsFrom: 'registry'` (`DIRECTORY_FLEET_LISTS=registry` in the control plane, off by default) the staff team list `GET /tenants` reads that summary instead of the directory's copy, saying when its rows were true (`asOf`, `consistency: 'eventual'`).
- 1ae03c8: A tenant's alarm can prune its own storage samples past retention after its meter reading of the day, and only once the directory lake holds a copy (`pruneTenantScopeStorage`, three new lake data sets for the samples). Behind `STORAGE_PRUNE_ON_WAKE`, on in TEST only.

### Patch Changes

- 759f984: A directory object reads one page of its parked changes and of its registry releases per apply, through an index, instead of reading and sorting the whole of each table every time.
- 9519812: The directory reads a tenant's page of a mirrored table (the backfill's and the comparison's) as an index range: an index on (tenant_id, key) for 21 tables, built once by the directory, and one `IN` in place of an `OR` for `lifecycle_revisions` and `peer_bindings`, so no page sorts or walks other tenants' rows (K-68 A2).
- 9da0245: After a tenant directory object is rewound, the directory asks it to send its apps to their install indexes again through a new stub each time, and an object whose projection is off answers at once (K-68 step 3f).
- 649ae2c: The scope gate and a scope's erasure epoch read a cut-over tenant's own directory object, so neither needs the directory's copy of it (K-68 step 3f).
- 2c3aed4: The pass's storage-sample prune now leaves a sample table whole while its lake data set captures and the lake has not confirmed its old rows (`pruneDirectoryScopeStorageRows`). A directory restore from an older export loads only the samples still inside retention.
- 8cac15a: The wire envelope has one version, `substrat-wire/2` (K-66, W9). The router and the control plane sign it whenever they sign, and the platform entry refuses a version 1 envelope as `malformed`. `WIRE_SIGN_VERSION` (both signers), `MCP_LINE_CALLER` (the router) and `WIRE_ENVELOPE_MIN` (the control plane) are no longer read; the MCP line's delivery always names its caller. An app whose entry predates version 2 is held at `dual` until it is pushed again. Removed from contracts' `wire-signing`: `WIRE_ENVELOPE_VERSIONS`, `WireEnvelopeVersion`, `WIRE_SIGNED_VERSION_DEFAULT`, `wireEnvelopeTag`, `wireEnvelopeMinOf`, `WIRE_ENVELOPE_MIN_VAR`, `v` on the claims and the signer's input, an expectation's `minVersion` and the refusal reason `version`; from control-plane-api: `platformWireVersionOf` and the signer's `version` setting. `version2-preflight` also holds on any envelope refused in the cutover window outside client noise, and on counts it cannot judge (absent, unread, sampled or cut short).
- Updated dependencies [489f482]
- Updated dependencies [e9c85d9]
- Updated dependencies [a663d11]
- Updated dependencies [49fc167]
- Updated dependencies [df42c04]
- Updated dependencies [3035ad1]
- Updated dependencies [0f2e02b]
- Updated dependencies [ebce816]
- Updated dependencies [def1831]
- Updated dependencies [1967b93]
- Updated dependencies [09d4bd8]
- Updated dependencies [3919acb]
- Updated dependencies [bb4d9bb]
- Updated dependencies [0789a64]
- Updated dependencies [36b724a]
- Updated dependencies [ef46290]
- Updated dependencies [10a7313]
- Updated dependencies [14fcab4]
- Updated dependencies [55f7ff5]
- Updated dependencies [61d6764]
- Updated dependencies [3a5d040]
- Updated dependencies [62b9d50]
- Updated dependencies [2c3aed4]
- Updated dependencies [1ae03c8]
- Updated dependencies [8cac15a]
  - @substrat-run/contracts@0.268.0
  - @substrat-run/kernel@0.274.0

## 0.273.0

### Minor Changes

- 543d2f2: The address of a customer's own server is checked, counted and logged when a person saves it, and refused from the app's own server. A connector call carries it only where `CONNECTION_TYPED_HOSTS` is on.

### Patch Changes

- 263da43: A permission projection that does not reach a tenant's scopes writes a `substrat.projection-failed` line to the worker's log, with ids and error codes only, whatever made the write it follows. The error is thrown as before.
- Updated dependencies [fd2bd5f]
- Updated dependencies [35ec5b7]
- Updated dependencies [0f90784]
- Updated dependencies [51beb9f]
- Updated dependencies [d2f45f6]
- Updated dependencies [7262273]
- Updated dependencies [5234ee7]
- Updated dependencies [3426f20]
- Updated dependencies [1cd2aa7]
- Updated dependencies [d73b88c]
- Updated dependencies [2b77211]
- Updated dependencies [d00921f]
- Updated dependencies [543d2f2]
  - @substrat-run/contracts@0.267.0
  - @substrat-run/kernel@0.273.0

## 0.272.0

### Patch Changes

- Updated dependencies [9d2744b]
- Updated dependencies [30a9eb0]
- Updated dependencies [345574d]
- Updated dependencies [345574d]
  - @substrat-run/contracts@0.266.0
  - @substrat-run/kernel@0.272.0

## 0.271.0

### Minor Changes

- cfb8a60: K-70: a tenant's reap destroys its admin archive key in the same transaction and keeps the tombstone, so the tenant's archive lives exactly as long as the tenant.
- ab1d8f4: K-70: the directory records where the admin log's whole archive began, its own backfill walks the admin rows before that sealed per owner (`backfill` with `archive: true`, the `backfillAdminArchive` admin action), and the admin log's prune is refused (`not-archived`) until that walk has ended.
- 8ff7946: The directory lake can carry the admin log's whole archive (K-70). With the archive switched on, each admin row ships beside its projection with the whole row sealed under its owner's archive key. `shredAdminArchive` destroys one owner's key for good.
- 8a22d8a: A contract binding names the contracts its caller's running version uses with personal data, and the offering install marks each one beside its bound marker (D-89, row 14 step 3-3).
- 03e79cf: kernel: `HostAdmin.seatScopeRoleUnlessRemoved` and `scopeMembershipTakenIn`: a scope role is seated only while the person's latest membership record at the scope is not a take, judged in the seat's own unit (K-82).
  adapter-sqlite: the conditional seat, in the scope's role unit.
  adapter-cloudflare: the conditional seat, through the scope object's `writeRoleTupleUnlessRemoved`.
  contract-tests: `scopeMembershipContractSuite` holds that the conditional seat refuses after a removal at the scope and seats after a later grant.
- 3792ee8: A delegation may name a contract the app offers instead of an app (`{ contract, permissions, channels: ['peer'] }`, D-89): whichever install a tenant binds to the app for that contract may act for a person there with those keys, and no other. The door hands the keys on as `bound`, and both scope hosts count them only once they find the calling install bound for the contract (`delegationThroughBindings`); the dashboard delivers the grant to each bound install (`GET /tenants/:t/scopes/:s/contract-bindings-to`), and `PERMISSIONS.md` names the row by its contract.
- 26f948f: A directory object in a jurisdiction exports to that jurisdiction's own destinations (`DIRECTORY_BACKUPS_EU`, `DIRECTORY_BACKUPS_US` and their own outside copies), never to `global`'s, and is expired and restored from there (D-78).
- 353e209: kernel: `registerMembershipExecutor`'s `copy` (level `'scope'` only) sends K-82's rollback copy after every recorded membership write, journaled as delivered only once it lands; `membershipCopiesOwed` is the switch-off read. `ScopeHost.executorOwed` lists the events an executor has not delivered, and `ExecutorScope.scopeMembershipOf` reads a person's scope roles with their position.
  adapter-sqlite: `executorOwed` and `scopeMembershipOf`.
  adapter-cloudflare: `executorOwed` and `scopeMembershipOf`, each one task of the scope's object.
  contract-tests: `scopeMembershipContractSuite` holds the delivered copy: every write copied, a copy that has not landed owed until its retry lands.
- d26478d: contracts: `membershipCopyInput` and the `copyScopeMembership` admin action (K-82).
  kernel: `HostAdmin.copyScopeMembership`, K-82's rollback copy: a person's tenant-node roles set to what a scope whose roles are its own decided, applied only at a later position, with no bound and no fence. The `_substrat_membership_copies` table and its statements.
  adapter-sqlite: the directory builds `_substrat_membership_copies` and takes the copy in one transaction.
  adapter-cloudflare: the directory builds `_substrat_membership_copies` and takes the copy in one unit; a tenant cut over to its own object (K-68 step 3e) refuses it.
  contract-tests: `scopeMembershipContractSuite` holds the copy: a stale or repeated copy changes nothing, a refusal records no position, and the copy raises no fence.
- 9dd7fe1: K-70: an outside connector release keeps its own record (`outside_connector_releases`): its newest upload and its newest approval or revoke, caught up from each admin row in the unit that writes it, on every start and after a restore. A live approval, a provider's current release, the catalog's providers and a repeat upload are read from it (`HostAdmin.outsideConnectorReleases`), so none lapses with the admin log's window.
- ebf6798: kernel: `withoutTenantRoles` drops a person's role tuples held at the tenant node, the read rule of a scope whose roles are its own (K-82).
  adapter-sqlite: a host with `ownRoles` reads no tenant-node role when it checks a scope.
  adapter-cloudflare: a scope whose roles are its own reads no tenant-node role from its directory.
  contract-tests: `scopeMembershipContractSuite` holds that a tenant-node role confers nothing at an own-roles scope, while a tenant-level grant of one permission still does.
- 1c80600: K-70: the reconcile parity reading judges each pass receipt's kind from the row before it kept in a record of its own (`pass_receipt_priors`, `HostAdmin.passReceiptPrior`), taken when the receipt is written from each scope's newest receipt or kill-switch row (`scope_reconcile_marks`), caught up in the unit that writes each row, on every start and after a restore, and kept as long as the admin log keeps the receipt. A receipt whose previous row the admin log's window has pruned is judged as before, not read as the install's first.
- 126ac06: contracts: `membership.roles-changed` carries `causedBy`, the request a scope-level executor write answers.
  kernel: `registerMembershipExecutor` takes `level: 'scope'` on a host that declares its scopes' roles their own (K-82): an add or a removal is effected in the scope it was asked in, with the fence, the bound and the role in one task, and a retry finds its own record. `orgs: 'join'` is refused at that level.
  adapter-sqlite: an `ownRoles` host effects a scope-level executor's adds and removals in the scope.
  adapter-cloudflare: an `ownRoles` scope class effects them in its own object; `CloudflareScopeHost` takes `ownRoles` to declare it.
  contract-tests: `scopeMembershipContractSuite` holds the scope-level executor: fenced adds through every removal door, no skew, every role taken, a committed retry writing nothing new.
- 4f2c4fe: contracts: `membership.roles-changed`, a kernel-authored event a scope whose roles are its own records on the person's `membership` entity (K-82).
  kernel: `recordScopeMembership` writes that event, the scope admin rows and, on a take, the removal fence at the event's id; `changeScopeRole` and `revokeScopeRoles` take a hook that runs in their transaction.
  adapter-sqlite: `ownRoles` declares a host's scopes' roles their own; every scope-role door then records the write in its own transaction. Off by default.
  adapter-cloudflare: `defineScopeDO`'s `ownRoles` (a boolean, or a function of env) does the same for a scope class; the tuple RPCs carry who wrote a role and for which tenant. Off by default.
  contract-tests: `scopeMembershipContractSuite`, every scope-role door's write recorded at an own-roles scope and nowhere else.
- 5d4144b: K-70: a store driver's first-rollout gate reads its own records — the newest finished-deploy attestation per driver and registration digest (`store_driver_attestations`, `HostAdmin.storeDriverAttestation`) and the row each rollout ended good on (`store_driver_good_rollouts`, `HostAdmin.storeDriverGoodRollout`) — caught up from each admin row in the unit that writes it, on every start and after a restore. The gate's verdict no longer depends on how much of the admin log is kept, and it reads no bounded scan of it.
- c00fc0c: K-70: a scope's studio admission keeps its own record (`scope_studio_admissions`), caught up from each admission row in the unit that writes it, on every start and after a restore, and gone when the scope is reaped or its row deleted. A reap reads it (`HostAdmin.studioAdmission`) to know whether the scope's studio workspace goes with it, so a scope admitted before the admin log's window is reaped with its workspace.
- 69cc2ac: Support grants (D-92 Q3): a tenant gives one app's developer team a time-bound read of its traces, stored in the directory on both adapters, with every give, revoke and read in the tenant's admin log.
- 6b3df3e: K-70: the down channel a fleet walk admitted has a record of its own (`_substrat_wire_down_channel`), written with the walk's admin row and caught up from the newest applied one on every start and restore, so the wire's signed-only admission no longer reads the admin log and survives its window. `HostAdmin.wireDownChannel` reads it.
- aae44b9: K-70: the wire readiness report judges the last confirming fleet walk from the walk's own record (`wire_walk_passes`, `HostAdmin.wireWalkPasses`), which keeps every pass that is not a dry run since the newest one the judgement stops at, caught up in the unit that writes each walk row, on every start and after a restore. A confirmed walk stays confirmed however much of the admin log is kept, and a dry run no longer takes room the walk's passes need.
- 3bcad30: A bound install whose use takes no personal data is answered without the fields an offered operation names personal, on its own call and on a person's call or read through it, at both scope hosts' doors (D-89, row 14 step 3-3). A caller the offering app names in `peers` is answered whole, and so is a person question.

### Patch Changes

- d5b3442: Authorize direct peer writes for a person under D-96 using the plugin's people binding in the K-72 read model. Person calls read only KV and a separate 10-second isolate cache. A rebind takes effect after KV propagation and at most another 10 seconds of isolate caching. The publisher seeds routes for peer delegations and marked people bindings. A missing KV route answers unavailable for 10 seconds per isolate and peer key, with one background publication request per window. The router carries the write facts in the signed peer invocation body, including in signed-only mode. The local serve broker marks calls from the served people master.

  Deploy the publisher and complete the K-63 people-binding backfill before deploying the router's KV-only person path. Verify that the routes and write facts are published before rebuilding a dependent that relies on them. Run `POST /people-bindings/backfill` as a dry run first, then apply it with `dryRun: false` while `PEOPLE_BINDING_BACKFILL=on`. Follow `nextCursor` for each pass and have tenants choose a master for any undecided installs that need direct writes.

- d5d73ac: An entitlement grant or revoke now reaches a tenant's existing installs: a revoked key was honoured until something else reconciled them (#4795).

  `provisionReconcileTarget` and `reconcileProgressOf` take the tenant's list, and `HostAdmin` gains `fleetEntitlements`.

- 8be9e6c: K-69: the lake drain is the scheduled pass's, fixed in code (`LAKE_DRAIN_OWNER`), and `SCOPE_WAKE_PHASES` is no longer read. A scope's own kick for its lake is answered `pass` and ships nothing, whatever value an environment still holds, and the `scope-wake-check` line no longer carries a lake count. A scope whose lake its broker owns (`DELIVERY_BROKER_LAKE`) is shipped from its drain object as before.
- caa692f: Every scope now has the storage a scope-level membership executor needs (K-82): a removal fence keyed by the position of the removal's own scope event rather than a time, and an admin log kept beside the role. The kernel exports the tables and the functions that raise and read the fence and record a row; both adapters build them. Nothing writes to them yet.
- fce5762: K-70: a scope's system and peer switch status read explains a module or peer that is off (who switched it off, why, when) from the switch's own record (`switchedOffByOf`), never from the admin log, so the explanation stays however much of the log is kept.
- Updated dependencies [ab1d8f4]
- Updated dependencies [8ff7946]
- Updated dependencies [25c9817]
- Updated dependencies [8a22d8a]
- Updated dependencies [d5b3442]
- Updated dependencies [03e79cf]
- Updated dependencies [df0a1a8]
- Updated dependencies [4e9ab92]
- Updated dependencies [2d1e228]
- Updated dependencies [3792ee8]
- Updated dependencies [d5d73ac]
- Updated dependencies [fc97662]
- Updated dependencies [353e209]
- Updated dependencies [d26478d]
- Updated dependencies [f57eef5]
- Updated dependencies [40b9512]
- Updated dependencies [56ed8fe]
- Updated dependencies [98c6d9f]
- Updated dependencies [9dd7fe1]
- Updated dependencies [ebf6798]
- Updated dependencies [1c80600]
- Updated dependencies [edca19a]
- Updated dependencies [02a5771]
- Updated dependencies [126ac06]
- Updated dependencies [4f2c4fe]
- Updated dependencies [caa692f]
- Updated dependencies [5d4144b]
- Updated dependencies [c00fc0c]
- Updated dependencies [69cc2ac]
- Updated dependencies [fce5762]
- Updated dependencies [6b3df3e]
- Updated dependencies [aae44b9]
- Updated dependencies [3bcad30]
  - @substrat-run/contracts@0.265.0
  - @substrat-run/kernel@0.271.0
  - @substrat-run/model-view@0.17.0

## 0.270.0

### Minor Changes

- fd59c8d: An upload carries a supervised delivery broker's facet, behind the switch that ships a scope's facet: `substrat push` packages it once the control plane lists `broker-facet`, the push route binds it beside a supervised scope's facet, the platform's broker forwards to the supervisor the generated entry registers, and the broker's relay goes through its supervisor's handle, pinned to its tenant.
- c29549e: The delivery broker's shadow recorder is deleted, with its comparison: `ShadowRecorder`, `compareDeliveries`, `witnessQueries`, `comparisonSince`, the `shadow` delivery mode, `/internal/delivery-comparison` (`DELIVERY_COMPARISON_PATH`) and the control plane's `/delivery-broker/comparison` are gone. A scope hands an event to its broker only where its mode owes it the lake or the relay, so a live scope owing neither hands off its intents alone. A control plane from before that still says shadow is read as off. The recorder's tables stay, unread, and their rows are pruned.
- 7250c66: A connection keeps the outside connector release it runs, by digest (`Connection.releaseDigest`), and staff move it between approved releases. A normal revoke is refused while a connection holds the release (#2614).
- c0e7cef: An export read can name a wanted type as a member of a contract (`ExportReadInput.offered`, D-89). The producer then releases it to an app bound to the scope for that contract, without the export's `readPermission`, and stamps each event with `offered`. A switched-off or unbound app gets what it always got. Nothing asks for it yet. `PERMISSIONS.md` lists the event members each offer releases, with the read key each skips, and refuses an offered event the module does not export. The release classifier reports events received through an offer separately from the permission keys a bound install holds.
- 5603d00: An app bound to another for a contract is told that app's events of a member it uses: the directory lists it as a subscriber with the member beside the list, and the relay hands that to the producer's export read (D-89).
- fc055b6: An outside connector release is held around every call: a start lease written before the approval is read, a revoke that waits for earlier starts, a script entry that refuses a lapsed lease, and a delivery that keeps the release its first attempt ran until it settles.
- 7f597c6: Process v1 holds on every host (K-77): a write a process's hold admitted fails the process at its next step, and a process that holds nothing has a deadline. The resume switch that held both back is removed: `PROCESS_RESUME_BINDING` and `PROCESS_RESUME_ON` are no longer exported, `SqliteScopeHostOptions.processResume` and the uploader's `processResume` option are gone, and a scope no longer reads `SUBSTRAT_PROCESS_RESUME`.
- 4a254e8: An app's routes in a routes facet reach the rest of the platform's door (`child`, `attachments`, `storeCall`, `peerAs`, the service accounts, the invite desk, `grantDeclaredShape`) through the door handle, and the door's hooks run in the routes facet (`routesDoorHooks`, `routesFacetHooks`, `defineRoutesHooks`, `loadRoutesFacetHooks`); called by nothing yet.
- 9a80216: An app's routes in a loaded isolate, its door (Track B, RFC §6.4): vertical-host's `routesFacetDispatch`, `RoutesDoorCalls` and `pinnedNodeFor` on the new `./routes-door` subpath, and `routesThrough` and `routesFacetApp` on `./routes-facet`; the adapter's door handle `defineRoutesDoor`, which `loadRoutesFacet` now binds as `SUBSTRAT_DOOR`. Nothing calls them yet.
- c72ebd3: An app's routes facet reaches the network only through the platform's egress gate, behind the scope facet's switch (off everywhere), through an exit (`SubstratRoutesEgress`) that writes the asserted tenant as the claim over whatever the routes wrote.
- ffc1fae: An app beside supervised scopes may run its own routes in their facet with `substrat.entry.routesFacet: true`, off by default: the generated entry imports no routes module, serves its door to the routes through handles pinned to the tenant, and runs the door module's hooks in the facet (`renderRoutesFacet`, `bridgedDoorOptions`, `localRoutesFacet`). `substrat push` packs the routes facet only for a platform that says it ships one, `--check` refuses it, and `substrat serve` binds it.
- 72f95ec: The platform's side of an app's routes in a loaded isolate (Track B, RFC §6.4): `loadRoutesFacet`, the live-read handle `defineRoutesLiveDoor`, and `liveReadsThrough` on the new `./routes-facet` subpath. Nothing calls them yet.
- d561e17: A release whose scopes are supervised may carry its routes as a routes facet: behind the control plane's own `routesFacets` switch, off by default, the uploader puts the platform's routes module in front of the app's entry, which hands each routed request to the routes facet with the tenant pinned before any of the app's code runs (`platformRoutesFacetDecision`, `registerRoutesDoor`, `routesFacetHooksFrom`, contracts' `./routes-dispatch`). The door's own paths (`ROUTES_DOOR_PATHS`) never reach the routes, and a request handed on keeps the platform's records of it.
- 5b6b6a7: Track B: the platform can register, read, withdraw and roll back a move of one existing scope into a facet on a deployed app, behind `SCOPE_FACET_MOVE_APPS` (unset everywhere); each staff move is written to the admin log.
- cbe21a1: A scope's move into a facet continues across wakes: a wake copies for its budget, pauses at a page boundary with the capture and the stage held open, and the next wake reads on from there (`FacetMovePaused`, `defineScopeDO`'s `facetMoveWake`).
- 186bf65: A supervised scope can hold the control plane's export, restore, rewind, redaction and delete to its own check of the control plane's version 2 signature, arguments included, behind `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM`, off by default (#3466). The platform entry now hands the control plane's verified call envelope and signature on to the app's door. A held restore's dump travels once, in the signed body.

### Patch Changes

- d6aa6cf: K-69: every script the hosted uploader uploads or serves is bound `SUBSTRAT_CADENCE_DUE=alarm`, so a schedule with a fixed cadence runs from its scope's own alarm with no setting. The `VERTICAL_CADENCE_DUE` switch, on in production since 12 December with no rollback, is no longer read. A script uploaded before keeps its bindings until its app is pushed or served again.
- 3816de8: K-69: a scope's own wake drains its platform requests wherever the control plane binds the drain object, and the tenant due index is noted into, read and nudged from wherever it is bound. `SCOPE_WAKE_PHASES` now names only the lake drain (`events`; `platform-requests` is accepted and changes nothing), and `TENANT_DUE_INDEX_NOTES` is no longer read. Both were on in production since 9 and 11 December with no rollback.
- 119f85d: A signed delete retried on a warm object form whose storage a first delete already wiped reaches the delete again, instead of failing on the missing meta table until the object restarts. A rewind the supervisor refuses for its signature is a definite refusal (`rewind refused: `), so the host drops the switch-hold claim it wrote for it rather than arming it.
- Updated dependencies [05217cb]
- Updated dependencies [fd59c8d]
- Updated dependencies [c29549e]
- Updated dependencies [7250c66]
- Updated dependencies [c0e7cef]
- Updated dependencies [5603d00]
- Updated dependencies [fc055b6]
- Updated dependencies [ae542e2]
- Updated dependencies [72945ae]
- Updated dependencies [7f597c6]
- Updated dependencies [c72ebd3]
- Updated dependencies [d561e17]
- Updated dependencies [5b6b6a7]
- Updated dependencies [15c8e10]
- Updated dependencies [186bf65]
  - @substrat-run/kernel@0.270.0
  - @substrat-run/contracts@0.264.0
  - @substrat-run/model-view@0.16.0

## 0.269.0

### Minor Changes

- e7fa814: Read a login's tenant rows in bounded directory pages while preserving tenant routing and access logs.
- 06c68d8: A module can take an event through a use (D-89): `events.uses: [{ use: '@acme/items@1', event: 'item-added' }]`, with its handler at `imports['@acme/items@1']['item-added']`. An event its producer stamps as that member (`offered`) runs the handler as this app, from whichever install the tenant bound, with no `peers` entry; the kill switch still holds. `PERMISSIONS.md` lists each such event. Nothing stamps an event yet.
- 50f486a: A person's call arriving through another app as a peer call may start a process (K-80, amending K-77): the run keeps that call's delegated keys and calling app, and every step runs under them again, so a step outside the keys, or one while the app is switched off, does not run.
- 9cff2d3: A dependent's binding to its people master records that it is the master's (`peer_bindings.people`, K-63): the install's people step and a person's pick of the master on the peers panel write it, a moved binding keeps it, and `PeerBinding.people` reads it. A control plane switched to `PEOPLE_MASTER_BINDING=enforce` refuses an install's peer call to its people master without such a binding, in the directory and in the routing read model alike; off by default. Staff can record the bindings made before with `POST /people-bindings/backfill`, a dry run unless `PEOPLE_BINDING_BACKFILL=on` lets it write.
- e36b63b: A queued call from another app may start a process in its target (K-81, proposed, amending K-77; D-90 step 3). The process runs each step as the calling app, with its start key checked again before every step, so a revoked grant stops it at the next one. A synchronous call, or a call asking who a person is, is refused. The door answers the run beside the result, and `POST /internal/vertical-run-status` reads it for that app alone. The control plane's drain keeps a call that started a process pending, follows the run each pass and settles the intent when the run ends.

### Patch Changes

- aaad075: Keep container passes running while their box is idle and preserve the full pass deadline when startup completes during timeout setup.
- Updated dependencies [39fbd5d]
- Updated dependencies [99d1d55]
- Updated dependencies [06c68d8]
- Updated dependencies [50f486a]
- Updated dependencies [175d316]
- Updated dependencies [9cff2d3]
- Updated dependencies [e36b63b]
- Updated dependencies [477bc89]
  - @substrat-run/contracts@0.263.0
  - @substrat-run/kernel@0.269.0
  - @substrat-run/model-view@0.15.0

## 0.268.0

### Minor Changes

- 7004cec: Read the latest and served versions of a team's apps together in bounded, audited deployment pages.

### Patch Changes

- 982b7b0: Add `substrat clone` for hosted app source. People who can manage apps can clone the project branch, and the workspace audit records each issued read.
- 59d7da9: Report each deployment's hosted, connected or missing project repository with a single metadata read per workspace page.
- Updated dependencies [7004cec]
- Updated dependencies [982b7b0]
- Updated dependencies [59d7da9]
- Updated dependencies [e093f4c]
  - @substrat-run/kernel@0.268.0
  - @substrat-run/contracts@0.262.0

## 0.267.0

### Patch Changes

- Updated dependencies [fca8335]
  - @substrat-run/contracts@0.261.0
  - @substrat-run/kernel@0.267.0

## 0.266.0

### Minor Changes

- c721713: List the newest and channel versions per app with a total and the latest Git repository. Use `substrat dashboard deployments --versions all` for full history or pass a recent version count.
- edaa457: Define the regional directory snapshot and its per-region publication key. Add a directory lookup that reads regional route policy and release together and excludes residency-pinned routes.
- 8631549: Expose the existing Signature V4 signer for bucket requests and add a staff client method for publishing signed regional builds.

### Patch Changes

- 652548f: Run the shared scope-host contract against Durable Objects on celld in CI.
- Updated dependencies [c721713]
- Updated dependencies [edaa457]
- Updated dependencies [864118e]
- Updated dependencies [8597299]
- Updated dependencies [ba7cf2d]
  - @substrat-run/kernel@0.266.0
  - @substrat-run/contracts@0.260.0

## 0.265.0

### Minor Changes

- cd1a6f4: `HostAdmin.endImpersonation` takes the session's tenant (K-68): named, the hosted directory reads the session where that tenant's records are kept, and a session of another tenant is unknown. The dev connector paths name their connection's tenant on a bind, a sweep and a dispatch's recorded calls.
- a60d8bf: A copy of another app's entity hears of every loss (K-75, #4511): a module's `withheld` handler is told of each withheld event of a type it imports, and every page of a list that declares `position: true` carries each row's newest number (`rowSequences`, `rowSequencesOf`).
- fec2fdf: Reaps and every tenant's copy cleanup are the tenant's due-work alarm's wherever `TENANT_DUE_WORK` is bound (and, for copies, a script can be reached): `REAP_OWNER` and `SCOPE_COPY_OWNER` are gone, and `SCOPE_COPY_OWNER_TENANTS` / `SCOPE_COPY_OWNER_PROBE` now choose only which copies leave receipts (K-69).
- d6160e2: The copy probe is retired (K-69, #3540): `scopeCopyOwnerTenants`, `scopeCopyProbeOf` and `scopeCopySelectorSeen` are no longer exported, and `ScopeCopyOwnerEnv` loses `SCOPE_COPY_OWNER_TENANTS` and `SCOPE_COPY_OWNER_PROBE`. Every tenant's copy cleanup runs from its own alarm, so they no longer choose anything.
- e43f657: A call made for a person between two apps one owner holds may write in the app that owns its people (D-96): the directory reads both apps' owners from the registry, the peer read model carries the answer, the router marks such a call (`PEER_CALL_OWNER_HEADER`), and `workerDoor({ delegations })` holds the call to reads only without that mark.

### Patch Changes

- 69b75a8: A tenant cut over with every family now has its peer bindings and resolution, an environment's serve and its preview's bind, a hostname's holder, and a bind's copy move judged on its own directory object, so dropping the directory's copy of its rows leaves none of them judged on rows that are gone (K-68 step 3f).
- 959171b: A tenant cut over with every family is judged, read and routed on its own directory object, so the directory's copy of its rows can be dropped (K-68 step 3f).
- eba64a9: The router's read model keeps a cut-over tenant's routes once the directory's copy of its rows is gone, reading them from the tenant's own directory object instead of unpublishing them (K-68 step 3f).
- b013781: A tenant created after the directory backfill finished can be cut over: its comparison counts it filled when it was created after every mirrored table was switched on (K-68).
- Updated dependencies [cd1a6f4]
- Updated dependencies [a60d8bf]
- Updated dependencies [6ef7c6c]
- Updated dependencies [2969d4f]
- Updated dependencies [e43f657]
  - @substrat-run/kernel@0.265.0
  - @substrat-run/contracts@0.259.0

## 0.264.0

### Patch Changes

- 7af9a6c: The scope's read-signal pass, missed and defect lines are written as log lines stamped with the team and the scope, so the team's Logs and the console show them.
- a5f5d90: The signal socket's session (`ReadSignalSession`) moves into the kernel, so every host that opens a signal socket answers a page the same way; `readSignalsContractSuite` holds a host to it. No change to what a page hears.
- 1d8617a: `substrat serve` fulfils `provision-child`: the child scope is provisioned under the dev node, kept across restarts and drained; the rules it shares with the control plane's drain move to `@substrat-run/contracts`.

  A child's id is reserved for its parent and slug before the entry is asked, the child types the home type declares are judged before anything is written (`childTypeRefusal`, shared with the kernel), and a child is recorded before its request settles `done`.

- 72e41d4: A vertical's service accounts are minted and seated only in the roles the scope's type has, so a scope whose type lacks one of them now provisions and reconciles instead of failing every time. A host answers the question with `scopeTypeHasRole`.
- 4f0820d: A page told `stale` for a read is not told again, and the read is not run again, until the page names an answer (#4577).
- Updated dependencies [a5f5d90]
- Updated dependencies [96b2ad3]
- Updated dependencies [1d8617a]
  - @substrat-run/kernel@0.264.0
  - @substrat-run/contracts@0.258.0

## 0.263.0

### Minor Changes

- 6589d68: An operation can declare `waits: { job }` (D-90): its route waits for the process it starts and answers 200 with its result and the run's final status, or 202 with the run's status address `GET /api/runs/{runId}`, which the person who started it, or one holding the job's start key on the entity it holds, reads.
- 22d1df9: The scope object can say whether a watched read still holds: it notes which tables each write could change, records what each read used and marks it `full`, `partly` or `poll`, and runs a read as the person to compare it with the answer the page holds. Nothing uses it yet; the socket that will comes next (#4361).
- 882e9e1: A page may open a signal socket at `GET /api/reads` and name the reads it shows; the scope object tells it which one to ask for again after a commit, and how far it may trust the socket for each (#4361 row 6). Behind `SUBSTRAT_READ_SIGNALS`, off unless set to `on`; with it off the socket answers `501` and the page polls as before. A refused read in a batch now carries a token.
- 7671d2c: kernel: the orphan-attachment phase takes an `owner` that is handed the window's scopes in place of the pass's visit, and exports that visit (`visitOrphanAttachmentScope`) for the owner's alarm. adapter-cloudflare: a tenant's due-work object takes an `orphans` row.
- 4ec7854: A pass of read signals runs a derived `get` or `list` once for everyone watching it with the same input, and each person's declared check alone, where no guard is declared (#4361 row 7). The kernel exports `sharedReadChecksOf`.
- fe62bde: Where `SUBSTRAT_CADENCE_DUE=alarm` puts a scope's due work on its own alarm, the sweeper's pass now leaves the scope's executor retries to that alarm too, and drains first attempts only. The alarm is armed for each retry as it is written, and runs it through the vertical's own host. `drainDue` takes `{ alarmRunsRetries }` for that; a host or sweeper older than it drains every retry, as before.
- f370abb: Where `SUBSTRAT_CADENCE_DUE=alarm` puts a scope's due work on its own alarm, the sweeper's pass now leaves the scope's freshness checks to that alarm too. The alarm records a verdict when a window lapses or the heartbeat is due, and a commit wakes it when a type it last judged stale may be fresh again. `checkFreshness` takes `{ alarmRunsFreshness }` for that; a host or sweeper older than it judges every pass, as before.
- 5e57633: A scope arms its own due alarm when it is provisioned or reconciled, rather than at its sweeper's first pass, where the bundle registers the vertical's own host and the sweeper says it leaves that work to scopes (`leavesDueWorkToScopes`). The platform's supplied sweeper carries the new answer.

### Patch Changes

- b7f9408: A scope that runs as a facet serves signals for reads: its supervisor holds the sockets and the facet runs the reads. Off unless `SUBSTRAT_READ_SIGNALS=on`.
- 3e69f72: A scope whose whole batch of events the lake refused now ships the events behind them, and an event too large for one request is refused and counted instead of stopping its scope. The refused events stay in the outbox, unstamped. `readUndrainedEvents` takes an optional `offset` and says where it started.
- 6114b0b: The control plane's `VERTICAL_READ_SIGNALS` (`all`, or exact app IDs) makes the uploader bind `SUBSTRAT_READ_SIGNALS=on` on the named apps' scripts, so their scopes open the signal socket. Unset binds nothing (#4361 row 6). The kernel exports the binding's name and value.
- Updated dependencies [6589d68]
- Updated dependencies [29a41f3]
- Updated dependencies [60d1432]
- Updated dependencies [3e69f72]
- Updated dependencies [22d1df9]
- Updated dependencies [882e9e1]
- Updated dependencies [68e95a6]
- Updated dependencies [31df219]
- Updated dependencies [7671d2c]
- Updated dependencies [4ec7854]
- Updated dependencies [6114b0b]
- Updated dependencies [49ab03a]
  - @substrat-run/contracts@0.257.0
  - @substrat-run/kernel@0.263.0

## 0.262.0

### Minor Changes

- aeb700e: A call made for a person no longer seats roles in the app it reaches: the roles the calling install's answer maps to hold for that one call, under its delegated ceiling, and each install's answer is kept for that install's calls alone. Only the person's own sign-in seats roles (D-96).
- dc3b321: An app serving a call made for a person may ask the install that made the call who that person is: the call reaches that install's `@substrat/identity.person@1` questions alone, holding that offer's permissions for the one call, with nothing seated (D-96).
- 244f40a: D-94: a person an app lets build for a scope confirms the install of a plugin built for it (`studioInstallFor`, `ControlPlaneClient.studioInstall`). The app is asked again on every call. The confirmation names the digests of the version's install review and of the promote review over the version it replaces, and the entitlement keys the plugin needs that the tenant does not hold, and anything else answers the review again. It adds the plugin's own name and none of those: an install that needs one the tenant lacks is refused until the workspace's owner adds it. The own name counts as one of them when an engine, or another app the tenant can install or runs, goes by it (`ownNameEntitlement`). A plugin the tenant suspended or archived is refused until the tenant turns it on or installs it again. Each step is a request to the control plane's own route as the tenant holding the scope, and each install is written to that tenant's admin log first (`confirmStudioInstall`).

### Patch Changes

- Updated dependencies [aeb700e]
- Updated dependencies [dc3b321]
- Updated dependencies [8be7d9e]
- Updated dependencies [244f40a]
- Updated dependencies [244f40a]
  - @substrat-run/kernel@0.262.0
  - @substrat-run/contracts@0.256.0

## 0.261.0

### Minor Changes

- 59da625: A schedule with a fixed cadence can run from its scope's own alarm instead of the scope sweeper's pass. Off by default.
- 75c84cd: D-84 as D-94 amends it: a peer binding made for a contract may name a child scope of the target app, while the child's parent is a live install, and a peer call then reaches that child. A call by name and a binding made for no contract never do. `contractBindingPlan` offers a child scope as a host to a plugin alone, and archiving a parent is refused while an install is bound to one of its children. A plugin that takes its people from an app is refused a child scope of that app as its host, since the app answers for its people in its home scope only. The dashboard's install form offers the home scope alone, so adding a child scope changes no install.
- 38662bd: A promote that changes the database of a private app copies every install before the new code is served, and is refused with nothing changed when a copy fails. `substrat promote … --without-copy` (`acknowledge.withoutCopy`) releases it without one, and is recorded. The copy is a backup the platform deletes after 30 days; `promoteVersion` takes `judgeOnly` (K-79).
- 7e21262: An event another app receives says where it stands in its entity's own stream: `event.sequence` has its number, and the number of the last event before it that the receiver was due, so a copy of the entity can tell a loss from an event it never subscribed to. An app that offers an entity keys its events on it, so they arrive in order (K-75). `RelayRouter.subscribers` answers each app with the types it imports.
- b2e6275: A named environment holds a scrubbed recording of a connector's calls, one per provider (D-93): `substrat environment connector-recording <name> <provider> <file>`, `HostAdmin.setEnvironmentConnectorRecording`, `PUT`/`DELETE /verticals/:slug/environments/:name/connector-recordings/:provider`. Production holds none. What answers from one is a separate choice.
- b2e6275: A named environment's connector calls can be answered from its recordings instead of the provider (D-93): `substrat environment effects <name> recorded-connections`. Nothing is sent, and a request with no recorded answer is refused. Off until the control plane switches it on.
- 2929c27: A tenant whose directory is cut over keeps its failures, runs, usage, markup, findings, storage windows and object ids first in its own object (K-68). Off until `DIRECTORY_CUTOVER` is on.
- 35d913f: A tenant whose directory is cut over keeps its lifecycle rows, stores, erasure keys and support sessions first in its own object (K-68). Off until `DIRECTORY_CUTOVER` is on.
  The directory backfill and the directory comparison each log one line of counts when a run ends.
- 3b74595: A paged list may declare `position: true`: its first page also says where the scope's event stream stood, so another app can start a copy from the list and read the events on from there (K-75).
- 975c855: An app that owns its people can take a call another app makes for one of them (D-96). `workerDoor` takes `delegations`, and `substrat entry` writes it for an app whose modules delegate to another app on the `peer` channel; that app must be in `substrat.calls` and admitted in `peers`. The person is who the receiving app's own directory knows, and the call can only read: `getScope`'s `delegation.readOnly` makes both hosts refuse and roll back an operation that changed a row.
- 2224604: D-96: a peer call may name the scope it means (`scopeId` on `peerClient(...).invoke` and `door.peerAs`): an install of the target app in the caller's tenant, or a child scope under one. It reaches that scope or is refused with `not_found`, never another one. A caller bound to one install may name that install and the scopes under it.
- b18c31a: An operation that only reads can say `query: true`, as one served by `GET` already does by its method. Behind a router switch that is off by default, another app's synchronous call made as that app may reach only such an operation, and a write in another app is queued (D-90).
- 47e9645: An install that no version ask reaches (no receipt yet, or one that left something open) can be reconciled from its tenant's alarm instead of the scheduled pass. Off by default.
- c383787: One tenant's directory object can be restored from its export into a fresh object, under a new epoch. Staff list a tenant's exports and load one through the control plane's directory-split routes. The restore is audited first, as the new `restoreDirectoryObject` admin action, and never brings back the key of an erased person. The backfill fills a restored or rewound tenant again.
- 7b57e9a: A tenant whose directory is cut over keeps its kill-switch records, its owed erasures, its ledger of script copies and its named environments first in its own object (K-68). Off until `DIRECTORY_CUTOVER` is on.
- 7885317: A tenant whose directory is cut over keeps its own row (name, status, serving hold) and its apps' bindings first in its own object, and is handed back to the directory before it is reaped (K-68). Off until `DIRECTORY_CUTOVER` is on.

### Patch Changes

- dedb9ef: Storing a connection of its own on a named environment now reaches the environment's scope. An app that keeps an owner record has none for an environment, so the delivery was refused and the scope kept sealing to production's key. An install without an owner record is refused as before. Update the app's packages and push the environment again to receive it.
- d34a5e0: A row that does not fit a column of the lake's stream stays in the outbox and is counted, and the rows around it ship. The stream dropped it without an error, and it was then marked as shipped. A lake sink may answer `refused`: the rows it left out of the batch.
- 7124849: In an app that runs both scope classes, a call to a scope no longer costs an extra request to ask which class serves it: the object asked checks and runs the call in one request, and a scope served from a facet asks the old object once per isolate instead of on every call.
- Updated dependencies [59da625]
- Updated dependencies [75c84cd]
- Updated dependencies [38662bd]
- Updated dependencies [22a9c68]
- Updated dependencies [7e21262]
- Updated dependencies [b2e6275]
- Updated dependencies [b2e6275]
- Updated dependencies [d34a5e0]
- Updated dependencies [2929c27]
- Updated dependencies [3b74595]
- Updated dependencies [975c855]
- Updated dependencies [2224604]
- Updated dependencies [91068a5]
- Updated dependencies [b18c31a]
- Updated dependencies [47e9645]
- Updated dependencies [c383787]
- Updated dependencies [2eedf53]
- Updated dependencies [7b57e9a]
  - @substrat-run/kernel@0.261.0
  - @substrat-run/contracts@0.255.0
  - @substrat-run/model-view@0.14.0

## 0.260.0

### Minor Changes

- f633fe3: Many declared reads in one request: `ScopeStub.readTogether`, and `POST /api/reads` for an app that mounts its operations with `reads: true`. The request's log line names each read and how it ended.
- 841b22d: The router admits a store call for an active child of the dispatched scope, judged by the directory's parent link (K-64, #2995). `createScopeLinkReader` on the routing entry reads the link.
- 5e7e2de: An install binds its app's contract uses as its last step, with the person's choice of host or install where several fit, and an install whose binding would be refused is refused before anything is made. The binding route answers an install that uses no contract without reading the team's other installs, and exports its answer type and the binding decision. Where the app also takes its people from the app its contracts bind to, the two choices are one (`oneInstallChoice`): either answers the other, and two installs of that app are refused before anything is made.

  A peer binding is one row per app, whichever of a workspace app's two names it carries. Every write names it by the new kernel rule `peerBindingName` (the name the caller's running version declares in `calls`, else the registered one); `resolvePeerInstance`, the router's peer read and `peerBinding` find it under either name (`peerBindingFor`), so an install bound under the registered name is the one a call by the bare name reaches; and `setPeerBinding` takes a row the caller holds for the app under its other name along (`peerBindingWrite`). `peerBinding` answers the row's own name. A name that already means another app, by a row or by a live app registered as exactly it, is never taken for this one, unless a person picks by that name. `setPeerBinding` refuses a child scope as a target, as every call does, and no contract binding offers one.

- 80065ec: A contract binding now admits the install it binds. The directory records the contracts a binding was made for on its peer-binding row (`contracts`, read back by `peerBinding`), and `HostAdmin.contractBindingsTo` reads the live bindings to an install. Every reconcile and provision carries that list, an empty one included, and the install's deployment converges its bound markers on it (`applyContractBindings`): a marker for each listed install, every other tombstoned, each bound contract's offered keys seated for the calling app. `/internal/provision` and `/internal/reconcile` take `contractBindings` and answer what they did. The contract-bindings route writes the contracts onto a row already held to the same install, and it and a move on the peers panel reconcile the installs they touch at once, answering `seated` per binding. An install's receipt keeps the list its reconcile delivered (`Scope.boundShapes.contracts`, compared with the new `HostAdmin.contractBindingTargets`), so the sweep reconciles one whose bindings moved while it could not be told. `setPeerBinding` with an empty `contracts` records none, and picking an install on the peers panel binds the contracts the app uses and that install offers. `peerGrantsStatus` counts a bound contract's keys. The retire guard and the push check read the install a row names and the contracts it carries. A use is bound to one install: picking another app's install on the panel takes the contracts it offers off the row that held them, and `contract-bindings` refuses (`binding_held`) a contract another install already holds. `setPeerBinding` takes `keepHeld`, which refuses (`conflict`) to move a row that names another install, in the write's own transaction; the contract-bindings route passes it, so two binds at once keep the first.
- b5437b5: The cost ledger records both Durable Objects of a scope in an app that runs both scope classes, so a scope served from a facet is billed for all it uses. The app names both at `/internal/scope-object-id`, `VerticalClient.scopeObjectId` is now `scopeObjectIds`, and a scope recorded before its app ran the second class is asked again once the bill shows an object of it that belongs to nobody. Nothing changes for an app with one scope class.
- 831784f: A directory object's export leaves out the dual-write's bookkeeping, and the object deletes its own export 35 days after a newer one replaced it, also when nothing is written any more, always keeping the newest.
- 99644ce: Every event carries its place in its entity's own stream: `entitySeq`, the count of the entity's events up to and including it, on the envelope and in `readHistory` and `readScopeHistory`. It counts every event about the entity, so a jump means a missing event only to a reader that receives all of them. It is kept through an erasure and a prune. Events written before this release have none.
- 38d1f87: A named environment holds secret settings of its own (D-83, #3530). A setting the version it serves declares secret is given with `substrat environment set <name> <KEY>`, which asks for the value without echo or reads it from stdin, or on the environment's Settings tab. It is sealed before it is stored, listed by name only and never shown again, and delivered to the environment at once and on every serve; production's secrets are never carried. `KEY=value` is refused for a secret key and stores nothing. `HostAdmin.setEnvironmentSecret` and `openEnvironmentSecrets` are new, `setEnvironmentSetting` answers `hadSecret`, and an environment lists `secrets`. One new directory table, `environment_secrets`, empty until a secret is set.
- 79ac887: An event edge always runs between the two apps' home scopes (K-64, #3625). Where a tenant has several live installs of an app, the earliest one sends and receives its events, as it already answers a peer call. Before, such an edge was refused as ambiguous and delivered nothing. An edge still waits while the home scope is suspended and several other installs are active. The options `homeScopeEnds` and `eventEdgeHomeScope` and the control plane's `EVENT_EDGE_HOME_SCOPE` are gone.
- 415223a: `recordConnectionUse` takes the connection's tenant as an optional last argument, as the connector-state calls do, and the platform's pass hands each connector sweeper the tenant of the connection it sweeps (`of`). A vertical connector's calls and every sweep name it (K-68).
- b5437b5: In an app that runs both scope classes, `newScopes: 'supervised'` on the scope host starts every scope the deployment does not hold yet in a facet, at its first provision or load. A scope that already has rows stays where it is until it is moved, and a release that runs the object form alone refuses a scope started this way instead of serving it empty. Absent, nothing changes.
- 1159002: `HostAdmin.connectionTenant` answers whose connection a provider's callback or a mail address belongs to. The hosted directory can answer it from its registry (`DIRECTORY_CONNECTION_LOOKUP`, off by default).
- 00060eb: D-94: a person an app lets build in a scope pushes with a scope-builder credential (`mintScopeBuilderToken`, `scopeBuilderTokenAuth`), handed to the studio with the app's `allowed` answer. It reaches only the deploy routes, and a push is refused before anything is published unless it is a plugin whose every use the app serving the scope offers, it names no other app (`calls`, `people`) and imports no events by name, and an app already registered was recorded as built for that scope (`scopeBuildRefusal`). The directory records that scope on the app (`builtForScope`). Which app it may push, and that the scope is an active one, is judged before the build starts too (`scopePushTarget`), the directory refuses a registration for one scope on an app not recorded as built for it, and the build's source is kept in the scope's own studio workspace (`BUILT_FOR_SCOPE_HEADER`, the optional `builtForScope` of `SourceBuildService`), so a refused push changes no source of the tenant's.
- dbc41d1: A script's scopes, sweeper and delivery broker ask for a drain over a binding that names the app, where the uploader gives one, instead of with the shared credential (K-58 step 6, #3374). Off until `SCOPE_PROMPTS_SERVICE` is set.
- 54e7cb4: D-88's serving ceiling, off unless `BILLING_SERVING_CEILING=on`: when a team with no card on file writes usage, its month is checked against the ceiling (`BILLING_SERVING_CEILING_USD`, default 50), at most once per 15 minutes. Past 80% a warning notice is recorded once a month, and at the ceiling every tenant its payer pays for is held until the month turns and a stop notice is recorded; each notice goes to the control plane's `servingNotify` option, which the control plane wires to the dashboard's new `BillingNotices` entrypoint (a service binding, `BILLING_NOTICES`). The dashboard mails the team's active owners from its own roster, so no owner address enters the control plane; without the binding a notice is recorded and logged as unsent. A card, a staff clear (`POST /tenants/:tenantId/billing/serving-hold/clear`) or the month's turn ends the hold. Billing shows the ceiling and the hold, and the cost rollup takes an `onRecorded` hook.
- a0a232a: D-94: each studio admission is written to the admin log of the tenant holding the scope (`admitStudioBuilder`, admin action `admitStudioBuilder`), naming the scope, the app, the version that answered and the login's issuer and subject; the directory lake keeps only the app and the version. An app's `allowed` answer is returned only once its row is written.

### Patch Changes

- 98c2d06: A new install's first request, and one pending when its app moves to the delivery broker, runs within seconds instead of waiting ten minutes or more.
- 1159002: The staff read of which tenant holds a hostname answers the claims the directory's dual-write makes. It read them as not claimed.
- 21ae836: Opening a connection's scope or attachments, its sealing keys, a rotation and a revoke can name the connection's tenant, and the platform's callers do. The hosted directory refuses a call that names another tenant (K-68).
- 195d1ac: The directory holds a scope's erasure keys, lifecycle records and support sessions to the tenant the host names (K-68).
- b5437b5: A scope moved into a facet, or rolled back out of one, takes its unfinished work along: the delivery mode the control plane told it, its broker handoff's marks and next retry, and the wakes it armed. They live in key-value storage, which the copy does not carry, so a handoff waiting for its retry was forgotten until the scope's next commit.
- 009a25d: With the tenants' alarms owning custom domains, archiving an app also arms the unbind of any hostname still bound to it.
- 973c160: A request that stays pending under the delivery broker (a provider asking to wait, a person who has not answered) is tried again by the platform until it settles, and no longer pauses the app's other requests.
- b5437b5: A scope rolled back out of a facet, or carried away from one, closes the live-read sockets the supervisor held, so their clients reconnect where the scope is served instead of waiting on an object that will push nothing again.
- b5437b5: The delivery broker (as an object and as a facet), its relay and the lake writer reach a scope through the record of the class that serves it, in an app that runs both scope classes. A scope moved into a facet was read at its tombstone, which refuses the broker's reads (a message would be retried until it was a dead letter) and gives the lake writer no events. Nothing changes where only one class is bound.
- Updated dependencies [cd15762]
- Updated dependencies [1240470]
- Updated dependencies [f633fe3]
- Updated dependencies [a325431]
- Updated dependencies [5e7e2de]
- Updated dependencies [80065ec]
- Updated dependencies [b5437b5]
- Updated dependencies [8c78b04]
- Updated dependencies [964b962]
- Updated dependencies [99644ce]
- Updated dependencies [38d1f87]
- Updated dependencies [79ac887]
- Updated dependencies [ce2b854]
- Updated dependencies [21ae836]
- Updated dependencies [415223a]
- Updated dependencies [676c789]
- Updated dependencies [c334e0d]
- Updated dependencies [973c160]
- Updated dependencies [34680c0]
- Updated dependencies [ca86112]
- Updated dependencies [1159002]
- Updated dependencies [7aad3ed]
- Updated dependencies [1aec389]
- Updated dependencies [00060eb]
- Updated dependencies [dbc41d1]
- Updated dependencies [e793a5b]
- Updated dependencies [54e7cb4]
- Updated dependencies [9c1ea2b]
- Updated dependencies [ee65aed]
- Updated dependencies [2d3255b]
- Updated dependencies [a0a232a]
  - @substrat-run/contracts@0.254.0
  - @substrat-run/kernel@0.260.0

## 0.259.0

### Minor Changes

- 6791e31: An event edge can reach the app's home scope where a tenant has several live installs, as a peer call already does (K-64, #3625), behind a setting that is off by default: `homeScopeEnds` on the cross-app sweep options (read by the sweep, the router kick and the edge health read) and `eventEdgeHomeScope` on both hosts (read by the replay lever). The control plane sets both from `EVENT_EDGE_HOME_SCOPE=on`. A second install is then told that its edge's events reach the home scope. Off, an end with several installs stays ambiguous and its edge runs nothing, as before.
- eb0693a: The connector-state calls take the connection's tenant as an optional last argument (`ConnectionOfTenant`); the hosted directory refuses a call naming a tenant the connection does not belong to, and the control plane's connector paths name it where they hold the connection.
- ab0c3aa: A tenant object can be asked to project its summary into the registry once (`requestSummary`), and the directory asks a page of the tenants its backfill filled (`requestTenantSummaries`), so a tenant at rest enters the staff team list.
- 16bd071: D-88's serving hold: `HostAdmin.setServingHold` holds every tenant a team's payer pays for until a given instant, and a tenant provisioned under a held team is held too. A held tenant's routes answer 503 with `Retry-After` at the hold's end, and its peer calls are refused. Nothing sets a hold yet.
- e326f84: `@substrat/studio.builder@1` (D-94): an app says whether a person signed in at its issuer may build in the studio for a scope. An app offers the contract in its model; the offer's keys are seated for the offering module's system principal, and only for a contract the platform calls (`PLATFORM_CALLED_CONTRACTS`). The deployment answers the platform at `/internal/platform-contract` (`answerPlatformContractLocal` on both hosts); the control plane asks at `/internal/builder/studio-builder` (`ControlPlaneClient.studioBuilder`), and the studio keeps an answer at most 300 seconds. All behind `STUDIO_TENANT_SIGN_IN`, set in no environment.

### Patch Changes

- 3b54b18: The directory holds a write addressed by a scope id to the scope's tenant, which the host now names on each of them, and refuses one naming another tenant before anything is written (K-68).
- 88d77e5: The control plane no longer reads `MANAGED_TENANT_USAGE`, `PASS_APPLICATION_RESTORE` or `VERTICAL_PURGE_DUE`: each held its final value in production past its soak, so managed-tenant usage, the pass-box application restore and due-by-event schedules are simply on. The adapter's doc comments say where `SUBSTRAT_PURGE_DUE` now comes from.
- Updated dependencies [be34991]
- Updated dependencies [cc5ea32]
- Updated dependencies [6791e31]
- Updated dependencies [eb0693a]
- Updated dependencies [3c42929]
- Updated dependencies [6ce4608]
- Updated dependencies [16bd071]
- Updated dependencies [e326f84]
  - @substrat-run/contracts@0.253.0
  - @substrat-run/model-view@0.13.0
  - @substrat-run/kernel@0.259.0

## 0.258.0

### Minor Changes

- d6cd8c2: Where a child scope's type accepts `app`, the app reaches the child's store as itself (K-64, #2995): `getChildScopeStore` with `actor: { kind: 'app', moduleId }` spends a proof that module's system door minted in the child with `ctx.storeProof`, checked against the module's own `system:` grants there. The proof is recorded as the app through that module (`appStoreProofMinter`), a name no person's id can take: no person's door spends it, and a direct `getScopeStore` refuses it. Such a call carries no person's token. A child type that does not accept `app` refuses it, as for operations.
- 95ead02: A module manifest can declare the contracts it `offers`, each with the operations serving it and the keys they check (`offersDeclaredBy` reads them off the model). `PERMISSIONS.md` renders them in an "Offered to bound installs" section. Both scope hosts' peer doors admit an install a tenant bound for an offered contract (a `bound:<contract>` marker naming that install, `boundMarker`) to that contract's operations alone, and the checker lets it hold only the keys of the contracts a live marker binds it for on that scope (`boundOfferedKeys`). Nothing seats a marker yet. The bump classifier reads that section, so a changed offer is a flagged minor rather than an unread section judged major.
- 19905f2: The route read model publishes which teams a login is in, for a host built with `publishLoginTeams`; `readLoginTeams` reads it back.
- de3d6a1: K-68: a tenant's directory object projects its summary into the registry (the staff team list) from its alarm, at most every four minutes and only after a write, behind `DIRECTORY_TENANT_SUMMARY` (off by default).

### Patch Changes

- d89bf7f: Deleting a preview no longer fails with 503 when its scope object is cold or was wiped a moment before: a wiped object keeps its nonce tables, and the control plane signs a call again and resends it once when the platform's entry could not verify it.
- Updated dependencies [d6cd8c2]
- Updated dependencies [586b68e]
- Updated dependencies [9b4fb38]
- Updated dependencies [95ead02]
- Updated dependencies [6c06d47]
- Updated dependencies [5b27b96]
  - @substrat-run/kernel@0.258.0
  - @substrat-run/contracts@0.252.0
  - @substrat-run/model-view@0.12.0

## 0.257.0

### Minor Changes

- f44afc9: A child scope type may declare `accepts: ['app']`, and then host code of its parent calls it as the app itself (`getChildScope` with `actor: { kind: 'app', moduleId }`), through that module's system door in the child (K-64, #2995). Off unless declared; the child's store door still takes a person only. The public `getSystemScope` and `getSystemAttachments` refuse a child its type keeps behind the parent, as `getScope` does, so the system door is no way round the declaration; schedules, job passes and relayed calls still run in every child.
- 22ca6c0: K-68: the staff team list and a hostname's claim are read from the directory registry — a summary row per tenant that the tenant objects will project into it (nothing projects yet, so the list stays empty and `GET /tenants` stays the staff list), and `GET /directory-registry/tenants` and `GET /directory-registry/hostnames/:hostname`, staff only and each on the access log (`listRegistryTenants`, `readHostnameClaim`).
- cb9640e: A call from another app reaches the app's home scope when the tenant runs several installs of it, where it was refused as ambiguous (K-64, #3625); a child scope is never the instance a call or a binding reaches. A resolution that chose the home scope says how many installs it chose among (`among`). The people binding, event edges and their replay lever keep needing exactly one install.

### Patch Changes

- 8d5c776: A snapshot taken inside a deployment (`snapshotScopeLocal`, behind a vertical's `/internal/snapshot`, the copy a promote takes before it moves a scope's schema) is now paged with the #2450 copy verbs: the source serves a page at a time, the fork stages each one and loads the stage in one transaction. A scope too large for one object's memory no longer fails the promote. Writes the source takes while it is read are caught up as a carry's are, and a copy that cannot come true after three attempts is refused with nothing loaded.
- Updated dependencies [f44afc9]
- Updated dependencies [89b0727]
- Updated dependencies [22ca6c0]
- Updated dependencies [00afcf5]
- Updated dependencies [cb9640e]
  - @substrat-run/contracts@0.251.0
  - @substrat-run/kernel@0.257.0

## 0.256.0

### Minor Changes

- c354da5: `CloudflareScopeHost.brokerRetirementVerdict(scope)` says where a scope stands for leaving the drain (K-74, #3473): `exempt`, `unreadable`, `withoutBroker`, `withoutSweepHandOff` or `leaves`. `scopeSupportsTenantBrokerRollout` and `scopeLeavesDrain` now read it, unchanged in what they answer.
- b1e5c87: The drain is retired (`DELIVERY_DRAIN_RETIRED`) only for a scope whose running version was recorded at push as handing a sweeper's report to the delivery broker: `platformBrokerSweepHandOff` on the stored manifest, decided from the bundle by `platformBrokerSweepHandOffDecision` (it carries `PLATFORM_BROKER_SWEEP_HANDOFF_MARK`, adapter-cloudflare 0.255.0 and later), and read by the host's new `scopeLeavesDrain`. A version pushed before the record, or built on an older adapter, keeps the drain.
- 08d3799: K-70: a read-only census of the directory lake. `HostAdmin.directoryLakeCensus` reads the keys of the rows a prune of a data set to its window would delete, with the prune's verdict, and `GET /directory-lake/census` names each one the lake does not hold.
- 2896605: A broker-live scope whose intent caps are lifted (B18, K-74) refuses at nothing: the 256-row and 4 MiB ceiling, and the reserve a routed connector delivery left for the module's own intents, are removed now that the drain reads pending intents in pages (#4183). Removed from the kernel: `MAX_PENDING_BROKER_LIVE_REQUESTS`, `MAX_PENDING_BROKER_LIVE_BYTES`, `BROKER_LIVE_MODULE_RESERVE_ROWS`, `BROKER_LIVE_MODULE_RESERVE_BYTES`, `PENDING_INTENT_LOAD_SQL`, `pendingIntentLoadOf`, `PendingIntentLoad`, `brokerLiveRoomRefusal`, `brokerLiveRoutedRoomRefusal` and `assertBrokerLiveRoom`. Every other scope refuses as before.
- 91b625f: A staff admission of a version may carry the digest of the install review it was made on (`POST /verticals/:slug/versions/:id/admit` with `{ review: { digest } }`). The admission's admin-log row records it, and the control plane refuses one whose digest the version's stored rows no longer give (`install_review_stale`). An admission without one is judged as before.
- f6146e5: A manager can list the tenants it provisioned (`GET /tenants/:tenantId/managed-tenants`), behind the `managedTenantList` option (off by default; `MANAGED_TENANT_LIST=on` in the control plane). `HostAdmin.listTenants` takes a `provisionedByTenant` filter.

### Patch Changes

- 5c65b13: `POST /sign-in-records/adopt` records, for an app's scopes with no sign-in record, the sign-in each instance already holds (K-67): read from the instance, dry unless `apply: true`, nothing delivered.
  `HostAdmin.beginScopeSignIn` takes `{ unrecorded: true }`: the hold is refused, and nothing cleared, while the scope has a record.
- Updated dependencies [a0dce40]
- Updated dependencies [7a8debb]
- Updated dependencies [b1e5c87]
- Updated dependencies [7307a8e]
- Updated dependencies [08d3799]
- Updated dependencies [2896605]
- Updated dependencies [91b625f]
- Updated dependencies [60e2c97]
- Updated dependencies [f6146e5]
- Updated dependencies [5c65b13]
  - @substrat-run/contracts@0.250.0
  - @substrat-run/kernel@0.256.0

## 0.255.0

### Minor Changes

- 129bd24: K-67: a preview's sign-in record follows the version it serves, so an older push's delivery records nothing (#4134), and a subject erasure that names no sign-in finds the person's own: the issuer the directory records and each login the app binds to them (`/internal/people/logins`, `HostAdmin.scopeSignIn`, `personLogins`).
- e077e27: The broker's lake receiver can ship a scope's events from the app's own script, sealed and stamped through the platform's sealer, where the uploader bound the outbox stream and the sealer (K-74). The Pipelines event sink moves into the kernel; control-plane-api re-exports it.
  The writer splits a batch into seal calls under both of the sealer's bounds, `LAKE_SEALER_MAX_ITEMS` and `LAKE_SEALER_MAX_CHARS` (now in contracts), so a backlog of large payloads is not refused as one call.
- 598be9e: The platform drain reads a scope's pending intents in bounded pages (#4183): `ScopeHost.listPlatformRequestPage`, `readPendingPlatformRequestPage`, a paged answer on the vertical's pending route, and `VerticalClient.listPlatformRequestPage`, which reads an older deployment's whole list as one page.
  A row's stored bytes (`PLATFORM_REQUEST_ROW_BYTES_SQL`, which the page bound and the broker-live budget share) now count every column, its id, status, attempts and instants included, since a restored row carries them as stored.
- fafebb0: One pending platform intent by id (`ScopeHost.getPendingPlatformRequest`, `readPendingPlatformRequest`, `id=` on the vertical's pending route, `VerticalClient.getPendingPlatformRequest`). The connect doors read the request they redeem this way instead of the scope's whole pending list; an older deployment's whole list is searched as before.
- 85d9a95: A live scope can owe its events to its app's relay (K-74): `HandOffOptions.relay`, stored as `live+relay` or `live+lake+relay`, so each event is owed the relay subscription beside the recorder and the lake. The control plane tells a scope so on its wake answer (`brokerRelay`) behind `DELIVERY_BROKER_RELAY`, off by default, and only while `SUPERVISOR_RELAY_SERVICE` is set.

### Patch Changes

- d040d6a: A sweeper's report intent arms the scope's wake and is handed to the delivery broker, as a reconcile ask is, so a scope whose only traffic is its sweeper learns its delivery mode and its broker sees the intent (K-74).
- Updated dependencies [3d0fd7a]
- Updated dependencies [7849297]
- Updated dependencies [1ac9295]
- Updated dependencies [3a30ce0]
- Updated dependencies [677cd85]
- Updated dependencies [129bd24]
- Updated dependencies [67748af]
- Updated dependencies [0e7930c]
- Updated dependencies [e077e27]
- Updated dependencies [598be9e]
- Updated dependencies [54e9ba1]
- Updated dependencies [fafebb0]
- Updated dependencies [85d9a95]
- Updated dependencies [9ec8648]
- Updated dependencies [252161a]
- Updated dependencies [e6ec6c9]
  - @substrat-run/contracts@0.249.0
  - @substrat-run/kernel@0.255.0

## 0.254.0

### Minor Changes

- e10c654: The platform's delivery broker relays over the relay's hosted transport where the uploader binds it (`SUBSTRAT_BROKER_RELAY`), through `supervisorRelayRouter`, with its scope ends on the app's own host; unbound, it relays nothing, as before. A relay router's `subscribers` is now told the sending scope.
- 2fd5b6f: A container pass's public reads are counted against the daily budget per (tenant, app) the app's worker reads share (D-86, owner decision 2026-12-09): contracts adds the `PassPublicReads` binding's names and schemas, the egress worker exports the entrypoint, the uploader binds it to a pass-box script with the app in its props where the control plane names the egress worker's service, and the pass box admits and settles each hop through it, refusing a read past the budget with a 429.

### Patch Changes

- Updated dependencies [e10c654]
- Updated dependencies [2fd5b6f]
  - @substrat-run/kernel@0.254.0
  - @substrat-run/contracts@0.248.0

## 0.253.0

### Minor Changes

- 2b7a4dc: A named environment has settings of its own (D-83, #3530). A person gives it a value for a setting the version it serves declares, neither a secret nor a model choice, with `substrat environment set <name> KEY=value` (`PUT /verticals/:slug/environments/:name/settings/:key`, `DELETE` or `substrat environment unset` to stop delivering it; `HostAdmin.setEnvironmentSetting`, audited with the key and never the value). It is delivered to the environment's scope at once and again on every serve, after what the app carries from production (`previewCarry`), so its own value wins, and production never sees it. `substrat environment ls` lists the keys. New in contracts: `setEnvironmentSettingBody`, `ENVIRONMENT_SETTINGS_MAX`, `ENVIRONMENT_SETTING_VALUE_MAX` and `settings` on an environment; in the kernel: `setEnvironmentSettingIn` and `APP_ENVIRONMENT_SETTINGS_COLUMNS`.
- c223c24: A public read follows its redirects in the platform, at most five (D-86): contracts adds `PUBLIC_READ_MAX_REDIRECTS` and `publicReadRedirect`, and a container pass's box follows each read's chain itself, judges every next hop by the public-read rule before anything is sent to it, and refuses a sixth redirect, whatever the client asked for. The supplied pass box in the platform entry is re-emitted with it.

### Patch Changes

- Updated dependencies [2af1c05]
- Updated dependencies [2b7a4dc]
- Updated dependencies [5b670f6]
- Updated dependencies [af3f2f3]
- Updated dependencies [c223c24]
  - @substrat-run/contracts@0.247.0
  - @substrat-run/kernel@0.253.0

## 0.252.1

### Patch Changes

- Updated dependencies [d504f6a]
  - @substrat-run/contracts@0.246.0

## 0.252.0

### Minor Changes

- 353ad2b: The pending-intent caps can give way for a broker-live app (B18, K-74), behind a switch that is off by default. New in the kernel: `intentCapsLifted`, `INTENT_CAPS_BINDING`, `INTENT_CAPS_BROKER`, `MAX_PENDING_BROKER_LIVE_REQUESTS`, `MAX_PENDING_BROKER_LIVE_BYTES`, `PENDING_INTENT_LOAD_SQL`, `pendingIntentLoadOf`, `brokerLiveRoomRefusal` and `assertBrokerLiveRoom`.
  A scope told `live` for production's broker under `SUBSTRAT_INTENT_CAPS=broker` refuses at 256 pending rows of any kind or 4 MiB of their stored bytes, not at `MAX_PENDING_PLATFORM_REQUESTS` or `MAX_PENDING_CONNECTOR_DISPATCHES`. That ceiling keeps the drain's unpaged read within one Durable Object RPC. Shadow, off and named environments keep the 32.
  4 MiB stored is at most 24 MiB once the vertical's pending route serializes it as JSON, which leaves room for the serialized string and the control plane's buffered body in one Worker.
  A routed connector delivery on such a scope stops short of a reserve kept for the module's own intents (`BROKER_LIVE_MODULE_RESERVE_ROWS`, `BROKER_LIVE_MODULE_RESERVE_BYTES`, `brokerLiveRoutedRoomRefusal`), so a connector backlog still never refuses `ctx.requestPlatform`.
  New in contracts: `MAX_PLATFORM_REQUEST_KIND_BYTES` (256). `ctx.requestPlatform` refuses a longer `kind`, in UTF-8 bytes, in every scope, as a parse failure.
  The pure host's switch is `intentCaps: 'broker'`. `assertPlatformRequestRoom` takes an optional ceiling.
  The broker shadow suite holds 33 intents admitted when live and refused in shadow or a named environment.
  The uploader binds the switch for the apps `intentCapsBrokerApps` selects, never for the issuer-mail app.

### Patch Changes

- Updated dependencies [5054c19]
- Updated dependencies [353ad2b]
  - @substrat-run/contracts@0.245.0
  - @substrat-run/kernel@0.252.0

## 0.251.0

### Minor Changes

- 8d25208: D-85: a container pass is priced at Cloudflare's list price for what its instance holds, times the markup in force (100 % by default, 0 % for a preview); `containerPassCostOf` and `containerPassPriceOf` replace the placeholder `CONTAINER_PASS_RATES`. A subject erasure that ends a pass's run now closes and announces its record (`job.pass-ended`, `lost`), and a scope copy closes the records it carried without announcing them. Behind settings that are off, the control plane serves a tenant's priced passes from the lake (`GET /tenants/:tenantId/container-passes`) and a preview create restores a reaped pass-box application (#4107).
- 87cefa0: A supervised scope's permission checks read the directory through its supervisor, pinned to the scope's own tenant, where the supervisor's upload binds it.
- 072f479: A supervised scope's facet can reach the internet through the egress gate, behind a setting that is off by default, and the gate reads a claimed tenant for its rate limit and log line alone.
- 5f8679a: A supervised scope's facet counts its scope work and hands each count to its supervisor, which writes the point and stamps who ran it.
- 9ea4990: The router can confirm a store call's proof with the scope it routes to before it signs the call (B5): `confirmStoreProof` in the kernel, `storeProofConfirmLocal` on both scope hosts, `/internal/store-proof-confirm` in vertical-host, the path admitted for the router's signature, and the router's `STORE_PROOF_CONFIRM` setting, off by default. The egress worker passes the dispatch's deployment to the router with each store call.
- 1b1a5e5: Track B: move an existing scope's data into a facet and back, in the corrected order (copy with a capture, check, fenced tombstone, then the route), with a per-scope record of the class and a move started by the scope's own wake. Off by default: a host routes and moves only when given `supervisedScope`, and a scope moves itself only under `SUBSTRAT_SCOPE_FACET_MOVE=on`.

### Patch Changes

- Updated dependencies [88eafb3]
- Updated dependencies [7c6b266]
- Updated dependencies [8d25208]
- Updated dependencies [ec0b09a]
- Updated dependencies [7740fd7]
- Updated dependencies [f650b58]
- Updated dependencies [a397e9c]
- Updated dependencies [5b732ab]
- Updated dependencies [9ea4990]
  - @substrat-run/contracts@0.244.0
  - @substrat-run/kernel@0.251.0
  - @substrat-run/model-view@0.11.0

## 0.250.0

### Minor Changes

- f6aa2f9: A cut-over tenant binds, issues and unbinds its hostnames first in its own directory object, recording each name's registry claim with the binding, behind the off-by-default directory cut-over switch (K-68 step 3e).
- fcec048: The directory cut-over (K-68 step 3e) can be decided by the registry: with `DIRECTORY_CUTOVER_AUTHORITY=registry` (off by default) a tenant's flip is asked of the registry first and the directory adopts it through the same gate, settling a refusal back in the registry; the parity read reports a want pending, refused or overridden.
- feaa989: The directory records the sign-in each app instance was delivered, and the router verifies a person's token on a store call against it (K-67, #3567). Each delivery of `substrat:auth` (the configure route, a managed tenant's provision, a preview's login) records its issuer and the app's own client, never the secret, on the scope's row (`HostAdmin.recordScopeSignIn`, optional and audited, implemented by the Cloudflare host; a reap clears it). The record rides the resolved route (`RouteTarget.signIn`, and `sign_in` on a KV route entry, present only when one is recorded) to the router, which hands it to egress with the dispatch, and egress passes it back as the store call's caller. It replaces the router's own per-app setting, which is removed. Off by default: the control plane records only with `SCOPE_SIGN_IN_RECORD` set to `on` (off, a delivery of `substrat:auth` clears any record instead), nothing is backfilled, and until an instance's next delivery a store call naming a person is refused, as before. With it on, one delivery at a time holds the scope until its record (`HostAdmin.beginScopeSignIn` and `abandonScopeSignIn`, optional, over a new directory table `scope_sign_in_holds`, at most a minute): another delivery is refused with a 409 problem document meanwhile, a delivery that changes the record clears it as it begins, a held delivery is aborted after 45 s (`configureInstance` takes an optional `deadlineMs`), and for ten minutes after a hold left unreleased every delivery records null, so the directory never records an older sign-in over a newer one. New in contracts: `scopeSignIn` and the `recordScopeSignIn` admin action. The pure SQLite directory carries the two new columns and records nothing.

### Patch Changes

- d23b887: Directory cut-over (off by default): a refused scope provision releases the scope id's route that an earlier failed attempt left behind, and the cut-over timer pass drains tenants marked behind before older ones.
- fb18460: A fork carrying an expiry whose lifecycle delivery keeps failing the same way files one ops-failure row, not one per transition of its tenant.
- 2a10478: A registry rewound while the directory cut-over is uninstalled still moves the epoch and fences, so the want it restored is decided afresh once the switch is on again (K-68 step 3e, #4126).
- f3a6bca: Directory cut-over (off by default): a cut-over tenant's removed scope takes its lifecycle receipts, asks, failures and failed object-id reads out of the tenant's own directory object too, so the comparison no longer finds them there as extra rows.
- c8b02ec: Directory split (off by default): a removed scope forgets its lifecycle revision, so the comparison no longer finds it in the tenant's own directory object as an extra row.
- 9260afe: Directory cut-over (off by default): a scope's recorded sign-in is written in the tenant's own directory object first for a tenant cut over to it, so a sign-in delivery to such a tenant no longer fails (K-67, K-68 step 3e).
- Updated dependencies [64e5134]
- Updated dependencies [feaa989]
- Updated dependencies [9b11546]
  - @substrat-run/contracts@0.243.0
  - @substrat-run/kernel@0.250.0

## 0.249.0

### Minor Changes

- f676c00: D-86: an app's worker may declare a public read (`substrat.publicRead`: `true` or `{ maxBytes }`). The push carries it on the manifest, the route read lifts it beside the outbound hosts (`RouteTarget.publicRead`), and the router hands it to the egress worker, which admits a `GET` or `HEAD` to an undeclared public host as a public read only behind `PUBLIC_READ=on`, off in every environment.
- 7ce32ea: The directory cut-over (K-68 step 3e) moves a connection's grants into a cut-over tenant's own directory object, keyed in both stores by (connection, permission, target). Behind `DIRECTORY_CUTOVER`, off by default.
- e04d5dc: A cut-over tenant provisions, moves, fences, claims and removes its scopes first in its own directory object, behind the off-by-default directory cut-over switch (K-68 step 3e).
- 5bb84bc: The egress gate refuses every address literal as a platform rule (`isEgressAddressLiteral` in `judgeEgress`), and `defineEgressGate` given no deny list is fed the platform's from `SUBSTRAT_PLATFORM_DOMAINS`, refusing every call when it names none. The packaged gate is re-emitted. The gate is still bound nowhere.
- e14e07d: A container pass's record goes to the lake (D-85, K-70), behind the pass-record switch that is off by default (`SUBSTRAT_PASS_RECORDS=on`, `passRecords` on the pure host). Each close of a pass record is announced in its own transaction by a kernel-authored `job.pass-ended` event (`jobPassEndedPayload`, frozen at schemaVersion 1: the pass, its run, app and version, runtime and instance type, start, end, duration, outcome and egress per host). The claim that takes a vanished pass's run over closes its record as `lost` at its last stamp in its transaction. The platform's pass box counts each request its container sends out on the open record, by host (`_substrat_job_pass_egress`, at most 100 hosts a pass, the rest under `*`), through the scope host's new `recordContainerPassEgress`. The kernel exports `closeJobPass`, `loseVanishedJobPasses` and `recordJobPassEgress`, which both adapters' job stores run.
- 211a6f6: A process run that ends `done` keeps the ledger rows that name a person, and its end writes each step, approval and compensation to the outbox as `job.step-recorded` (who acted, never a step's memo; at most 32 per end, then a count of the rest), classified with the person it names, and under the trace of the call that started the run, which `ctx.jobs.start` now records on it.
- 913465f: Process v1, behind a switch that is off by default (`processResume`, `SUBSTRAT_PROCESS_RESUME=on`): a process checks the entity it holds on resume and fails when a write its hold admitted changed it; it then undoes its steps, except an undo that could replace that write, which is left as needs action while the others run. A process that holds nothing fails once its deadline (its start plus `holdMs`) passes, and undoes its steps.

### Patch Changes

- 539bd9d: Directory split (behind switches that are off by default): a legacy-keyed mirror change no longer drops a newer parked change of the same row, and a cut-over tenant's connection-grant revoke that moves only the tuple keeps its admin row.
- 0dbdf1d: The kernel's, the contracts' and both adapters' refusals and errors say app instead of vertical and module where they said engine (D-75). A value stored or matched elsewhere keeps its words: the auto-admission note (`auto-admitted: private vertical`), which the staff gate compares with what a version stored, and a log line an operator searches for.
- f76a56d: A process hold counts only the writes an operation keeps, so a write a rolled-back `ctx.atomic` undid neither refuses the operation nor marks the process changed. Under the resume switch, a step of a process that holds nothing is refused in its own transaction once the deadline has passed, and a parked run waits for a recorded deadline only while the switch is on.
- Updated dependencies [3c421d6]
- Updated dependencies [49dde95]
- Updated dependencies [5b35ebd]
- Updated dependencies [6a054a9]
- Updated dependencies [04a3c2d]
- Updated dependencies [f676c00]
- Updated dependencies [5bb84bc]
- Updated dependencies [5409069]
- Updated dependencies [0dbdf1d]
- Updated dependencies [e14e07d]
- Updated dependencies [211a6f6]
- Updated dependencies [913465f]
- Updated dependencies [f76a56d]
  - @substrat-run/contracts@0.242.0
  - @substrat-run/kernel@0.249.0

## 0.248.0

### Minor Changes

- 56ec35d: D-85: a scope can record each container pass (what it ran on, from when to when, how it ended), read back with `jobPasses`, behind a switch that is off by default (`passRecords`, `SUBSTRAT_PASS_RECORDS=on`), and a pass is priced from a dated rate whose figures are a placeholder of 0 (`containerPassPriceOf`).
- cfb22f6: A tenant whose directory is cut over (K-68 step 3e, behind `DIRECTORY_CUTOVER`, off by default) creates, re-seals, keys, uses, keeps connector state on and revokes its connections first in its own directory object, and reads them there. The directory routes a connection id to its tenant, is written after the object as the fallback, and refuses any other write of those rows. A connection's grants stay in the directory, and a revocation's cascade to them rides the object's write. A tenant already on keeps its connections in the directory until its next flip on.
- 9a7a916: A directory object (the registry and each tenant's) can export itself (D-78). With the control plane's export switch on, each object counts its own changes, a write arms its alarm, and the alarm writes the object's tables (not the lake's data sets) to the directory backup bucket once it changed, at most once a day by default, and to a copy outside the account where an S3-compatible destination is configured. An object in a jurisdiction is not exported until a destination for it is configured. Off by default; off, an object is unchanged. The kernel exports `DIRECTORY_LAKE_DATASETS`, the tables each lake data set reads.
- 14c8946: A directory object (the registry and each tenant's) can be restored to a point in time (D-78). Staff read an object's bookmarks and rewind it through the control plane's directory-split routes. The rewind is audited first (the new `rewindDirectoryObject` admin action), and without `force` it is held to a bookmark the object recorded within 24 hours and refused for a tenant cut over. Its answer carries the bookmark that undoes it. With the control plane's bookmark switch on, each object records a bookmark before its own schema changes; off by default.
- ae00aed: A relay between two environments' brokers (D-83, #3530; K-74). Behind a router switch that is off by default (`ENVIRONMENT_BROKER_RELAY=on`), a named environment's broker relays to the broker of its pair, the environment the same rule as its peer call resolves, dispatched as no install, and the relay envelope names the pair's environment (`relayEnvelope.target.environment`, new and optional), which vertical-host's relay door hands to that environment's broker (`deliveryBroker(env, tenant, environment)`). Production's relays are unchanged and name no environment. A scope supervisor refuses a relay naming an environment. The router's dispatch decision gains `targetEnvironment`. Off, an environment's relay is refused as before.
- 9f54e07: Cross-app events per environment (D-83, #3530; K-74). Behind the router switch that carries relays between environments (`ENVIRONMENT_BROKER_RELAY=on`), the directory answers a named environment's broker which apps subscribe to an event type it exports: the apps whose pair of that environment (the environment of its name, or the one it was paired with) is live and runs a version that imports the type, never an app's production install (`readRelaySubscribers`, `ControlPlaneDO.relaySubscribers` and `createRelaySubscribersReader` take `{ environments }`). Off, such a caller is answered as every preview is, with nobody.
- eaebbfa: A named environment can be paired with an environment of another name of a target app (D-83, #3530). A person pairs it per target app with `substrat environment pair <name> <app> <env>` (`PUT /verticals/:slug/environments/:name/peer-pairs/:target`, `DELETE` to pair it by name again; `HostAdmin.setEnvironmentPeerPair`, audited), and every peer resolution then reaches that environment in place of the one of its own name. It is never production at either end and never falls back to the same-named environment. Off by default: a pairing can be made only on a control plane with `ENVIRONMENT_PAIRED_PEER_CALLS` set to `on` (`environmentPeerPairs`), and taking one away is never refused. New in contracts: `setEnvironmentPeerPairBody`, `PEER_PAIRS_PER_ENVIRONMENT_MAX`, and `peerPairs` on an environment; in the kernel: `setEnvironmentPeerPairIn`, `environmentPeerPairIn`, `APP_ENVIRONMENT_PEER_PAIRS_COLUMNS`.
- 647fe27: A named environment whose target app has no environment of its name can be answered from recorded calls (D-83, #3530). A person gives the environment a scrubbed recording of that app's answers with `substrat environment record <name> <app> <file>` (`PUT /verticals/:slug/environments/:name/peer-recordings/:target`, `DELETE` to take it away; `HostAdmin.setEnvironmentPeerRecording`, audited without the recording; the directory scrubs what it is given whatever its `scrubbed` mark says, `scrubbedPeerRecordingOf` in the kernel). The router answers a call whose operation and input match a recorded entry exactly and dispatches nothing (a recorded input keeps each redacted value as a digest of the original, so two inputs that differed never share an answer); a call the recording does not hold, or one made for a person, is refused, and production is never called in its place. Off by default: the router answers from a recording only with `ENVIRONMENT_RECORDED_PEER_CALLS` set to `on`, and until then such a call is refused as before. New in contracts: `peerRecording`, `scrubPeerRecording`, `answerFromPeerRecording` (both now async), `scrubJsonValue`, `digestScrubJsonValue`, and `peerRecordings` on an environment.
- fa4b20b: A scope type may name the role its owner is seated in (`ownerRole` on a scope type declaration, one of the type's own roles). Provisioning and the owner hand-over seat that role on a scope of the type, and `ownerRoleKey` stays the role for a type that names none. The registry carries it only when declared, so no permission digest moves; the permission diff, `PERMISSIONS.md` and the bump classifier show a change to it.

### Patch Changes

- e26800e: Re-check the approval key on a process's held entity when the approved operation runs. A revoked approval key stops the process and uses its existing compensation path.
- Updated dependencies [ee5c6c5]
- Updated dependencies [56ec35d]
- Updated dependencies [9a7a916]
- Updated dependencies [14c8946]
- Updated dependencies [ae00aed]
- Updated dependencies [eaebbfa]
- Updated dependencies [647fe27]
- Updated dependencies [e26800e]
- Updated dependencies [fa4b20b]
- Updated dependencies [a960fd0]
- Updated dependencies [0f46b43]
  - @substrat-run/contracts@0.241.0
  - @substrat-run/kernel@0.248.0
  - @substrat-run/model-view@0.10.0

## 0.247.0

### Minor Changes

- a61976d: Entity holds complete (Track C): a process declares `holds` for entities beyond the one it addresses and `admits` for the writes its lifecycle allows while it waits (`admittedIn`), and an operation addressing a held entity is refused when it changes rows without emitting.

### Patch Changes

- Updated dependencies [46f1028]
- Updated dependencies [7ada012]
- Updated dependencies [a656ccd]
- Updated dependencies [059f0e6]
- Updated dependencies [a61976d]
  - @substrat-run/contracts@0.240.0
  - @substrat-run/kernel@0.247.0

## 0.246.0

### Minor Changes

- 902ac00: An outside connector's release can be uploaded, approved by a person and revoked on its exact bytes (#2614, outside-connectors.md §2). Contracts carry the release manifest and upload shape (`outsideConnectorManifest`, `outsideConnectorReleaseUpload`) and three admin actions; hosts write each step as one admin-log row (`HostAdmin.recordOutsideConnectorRelease`). The control plane names a release by the digest it takes of the bytes it received (`bundleDigestOf`, as a listed version is admitted, #3612), keeps the bytes content-addressed and hashes them again on every read, and reads a release's live approval back from the admin log on every ask, refusing when the log cannot be read. The routes answer 501 unless the control plane is given a store for the bytes (`outsideConnectorReleases`). Nothing runs a release yet.
- 1fd6619: Module code reads the platform's profile copy of a person (K-63) with `ctx.personProfile(principal)`, read-only and scoped to the operation's own scope, through a reader each host is handed (`personProfiles` on `SqliteScopeHost` and `defineScopeDO`); the generated entry wires it to the tenant's identity directory. The profile answer also carries the person's address, kept in the same copy and removed by the same erasure.
- 4b6ae3d: Processes: a step another person approves (`approvals`, `ctx.jobs.approve`, `pass.approval(name)`, run through the approver's door), compensations run as the app on the starter's behalf when a process fails for good (`pass.step(name, fn, retry, { compensate })`), and "needs action" for a step not safe to repeat (`repeatSafe: false`, `ctx.jobs.resolve`). A waiting process parks without spending an attempt (`JobDriveReport.waiting`). A process pass now ends `done`, waits, or fails: it no longer commits a cursor part-way, and it cannot be detached.
- f23ca92: A scope-store call can be made for the signed-in person (K-67). Host code passes the person's access token as `onBehalf` (`getScopeStore`'s options, or `door.storeCall`); the router verifies it against the issuer the platform records for the app, signs a pseudonymous person on the store envelope's version 2 and strips the token, or refuses with `substrat.person_refused`. No issuer is recorded for any app by default, so a call with a token is refused and every other call is made as the app, as before. A host with no router in front of its store refuses a token, and a direct binding hands the driver the actor `app`. `@substrat-run/contracts/store-actor` adds `storePersonActor` and `storeSessionActorVerdict`, the rule a driver ties a session to its actor by.
- cf2024e: A supervised delivery broker writes its telemetry and ships its counts and delivery events through its supervisor's handle, into whatever the supervisor's script binds, refusing anything not its own broker's (#3466).
- 9c141a5: The rest of the lifecycle heal and the storage gauge can run from a tenant's own alarm (K-69, #3540). With a lifecycle retry owner, a hold its deployment has not acknowledged is handed to the owner, due now, like every other delivery the heal finds, so the heal delivers nothing itself. The storage-gauge phase takes an `owner`: it selects the scopes due as before and hands them over instead of reading them, and `takeScopeStorageReading` reads and records one scope exactly as the phase does. The tenant due-work object gains a `gauge` kind. Both stay off until the control plane's switches are set.
- 01b36d3: Every event records the W3C trace id of the call that emitted it: a `trace_id` column on the outbox, stamped by both scope hosts from `InvokeOptions.traceId` or the request now running, lifted onto the drained event as `traceId`. The events lake writes it once its stream is recreated with the new schema and the control plane's `LAKE_EVENTS_TRACE_ID` is on (off by default). The control plane names the delivery broker's Analytics Engine dataset in each environment.

### Patch Changes

- Updated dependencies [902ac00]
- Updated dependencies [1fd6619]
- Updated dependencies [4b6ae3d]
- Updated dependencies [f23ca92]
- Updated dependencies [9c141a5]
- Updated dependencies [01b36d3]
  - @substrat-run/contracts@0.239.0
  - @substrat-run/kernel@0.246.0

## 0.245.0

### Minor Changes

- f7f9233: A local run can serve the delivery broker through the platform's supervisor: `substrat.entry.broker: "supervised"`, off by default and only beside `substrat.entry.scopes: "supervised"`, makes the generated entry export the broker's supervisor and `substrat serve` bind it with the packaged broker. Every push path refuses the opt-in. `brokerFacetCodeFrom` also reads a broker facet published from a Text module (`BROKER_FACET_KEY`).
- e3a6b75: A listed app's named environment serves a newer major from a fresh script of its own, as production does: its data moves there once and the script it left keeps a rollback snapshot, and is deleted at a later serve once that snapshot has expired. A private app's environment still serves every version on its one script.
- 3cfd5e1: The receiving app's broker applies the delivery policy each relayed import declares: a relayed event goes into its store under a subscription per import (attempts, backoff, order per key and dead letter), an undeclared one under the platform's policy, and the uploader writes each version's imports as `SUBSTRAT_BROKER_IMPORTS`. A relayed event carries its ordering key.
- 443e50b: Process v0 (Track C): a declared job with `process: { holdMs }` records who started it, holds the entity its `holdFor` operation addresses, and runs each step as that person, re-checked before every step.
- f7f9233: A local `substrat serve` with a supervised broker sets its local-serve marker (`LOCAL_SERVE_MARKER_VAR`), and a scope supervisor holding the local platform credential reads it as a standalone script's evidence only with no control plane configured and the dev node pinned (`localServeStandalone`). Serve refuses a project that sets the marker itself.
- edebe33: A version can carry a retirement date (`VerticalVersion.retiresAt`) for a version that holds back the retirement of the platform's shared credentials (#3374 decision (c), K-58 step 7). Staff set it with `HostAdmin.setVersionRetirement`, or `POST /verticals/:slug/versions/:id/retirement` while the control plane's `versionRetirement` is `on` (off by default). It must be at least 90 days out, it is never moved earlier, and each change is audited. The date is shown on the owner's version list and in the release notice of every install that runs the version (`retirement`). Nothing happens at the date.
- bfd7658: RFC wire-signing Q5: the streamed attachment upload is signed with a stream marker (`substrat-wire-stream/1:<length>:<sha256 of the metadata header>`) that the platform entry verifies without reading the body, and the control plane checks the stored sha256 against the one it hashed while sending, removing a mismatched attachment through the new `POST /internal/connector-attachment-discard` and recording an ops failure. `WIRE_UNSIGNED_ROUTES` is now empty, and the readiness report blocks `signed-only` on every script whose entry cannot verify a marker (`streamMarker` on the capability record).

### Patch Changes

- ff595ca: A supervised scope's broker calls are pinned to the environment the control plane confirmed in its answer to the supervisor's own kick, and refused until a kick has confirmed one; a facet naming any other is refused.
- Updated dependencies [713e5a1]
- Updated dependencies [e3a6b75]
- Updated dependencies [3cfd5e1]
- Updated dependencies [443e50b]
- Updated dependencies [f7f9233]
- Updated dependencies [53795e9]
- Updated dependencies [79bc39d]
- Updated dependencies [b5b3fdf]
- Updated dependencies [edebe33]
- Updated dependencies [ee54a04]
- Updated dependencies [bfd7658]
- Updated dependencies [3b08edb]
  - @substrat-run/kernel@0.245.0
  - @substrat-run/contracts@0.238.0

## 0.244.0

### Minor Changes

- 9e97cf9: With a lifecycle retry owner, a live scope's lifecycle delivery that never ran is the tenant alarm's: the heal hands it over instead of delivering it. A hold not acknowledged yet is still delivered by the heal.
- dbb7b4f: A supervised scope's supervisor can check a peer call's router-signed envelope itself before its facet runs it (`admitSignedPeer`), behind `SUBSTRAT_SUPERVISOR_SIGNED_PEER`, off by default: the peer door hands the envelope on beside the call (`verticalInvokeLocal`'s `signedPeer`), and the facet runs the signed operation and input.

### Patch Changes

- 83cae6e: `defineScopeSweeperDO`'s documentation says what `intervalMs` and `runJobs` still decide with `SUBSTRAT_PURGE_DUE=event` off and on, and that a new scope waits for the loop's next pass (#4010).
- Updated dependencies [df6a191]
- Updated dependencies [dbb7b4f]
  - @substrat-run/contracts@0.237.0
  - @substrat-run/kernel@0.244.0

## 0.243.0

### Minor Changes

- b9b96c4: `PEER_READ_MODEL=on` logs where each peer answer came from (memory, KV or the directory, with the reason the directory was asked), and `peerOnReadEvidence` judges a window of those lines.

### Patch Changes

- Updated dependencies [a32f2d7]
- Updated dependencies [e15f2ae]
  - @substrat-run/kernel@0.243.0
  - @substrat-run/contracts@0.236.0

## 0.242.0

### Minor Changes

- 3fcc046: adapter-cloudflare: the tenant due index keeps connections' rows apart from the tenants' (`noteConnection`, `overdueConnections`), and `defineConnectionSweepDO` takes an optional `index` to note into after every check, arm and clear. control-plane: behind `CONNECTOR_SWEEP_CHECK` (unset by default), the pass reads the index's overdue connections before walking every connection: `compare` still walks every pass, `index` walks once an hour as the fallback, and a stored connection is armed at its write.
- 4d2d21c: Each copy-ledger write that hands copies over (a recorded copy, a confirmed move from an eligible source, a settle to eligible) logs what the directory saw of the copy selectors, and a tenant's object logs a copies handoff that none of its own selectors matches (`scopeCopySelectorSeen`).
- f9ebf17: With a lifecycle retry owner, the tenant-record ask is the tenant's alarm's: the heal hands each unrecorded scope over instead of asking it, and the owner asks again a quarter hour on while the deployment cannot record (`LIFECYCLE_TENANT_ASK_RELOOK_MS`).
- 2126960: `ListedControlPlaneDO` serves the directory behind a prototype that holds only its public RPC methods (`CONTROL_PLANE_RPC_METHODS`, compile-checked against the class), each forwarded to a `ControlPlaneDO` constructed inside it. The class's internal helpers are then not RPC methods. Opt-in: nothing serves it unless a script exports it as its `ControlPlaneDO`.
- 09c58dd: `CloudflareScopeHost` takes `projectsVerticals`, the verticals whose scopes its scope namespace serves. With it set, a permission projection (the fan-out after a tenant-level write, and the push on provision and unarchive) skips a scope of any other vertical, which keeps reading its permissions from the directory. Unset, every scope the directory lists is projected into, as before.
- 1cd187c: `defineScopeDO(modules, ops, { rpc: 'listed' })` serves a scope as its own Durable Object behind a prototype that holds only the scope's listed RPC methods (`SCOPE_RPC_METHODS`) and the hooks the runtime calls (`fetch`, `alarm`, the WebSocket handlers). The scope class's internal helpers are then not RPC methods. Opt-in: without the option, `defineScopeDO` returns the scope class as before.
- 83f01d3: Add `secretBoxCanaryPreflight`: what each SecretBox canary mode would do with a host's key on its directory. It seeds nothing and leaves one access-log receipt of verdicts (`secretBoxCanaryPreflight` joins the access-log methods).
- 7c49b08: Add an opt-in SecretBox canary (`secretBoxCanary`: `fresh-only` or `adopt-oldest`, off by default): every seal first proves the host's key is the directory's, so a wrong key refuses as no key does instead of writing what the right key cannot open.
- fb6fde9: A store driver's rollout and rollback audit rows record the registration digest they were moved under (`registrationDigest` on `beginStoreDriverRollout` and `finishStoreDriverRollout`). With the first-rollout attestation gate on, a rollout is judged again after a deploy changes the driver's isolation basis, and needs an attestation written after the last good rollout.

### Patch Changes

- 6cb7bde: A directory whose connections table predates the owner column and has no live-connection index starts again: the index is created after the column is added, not before.
- b1b1bce: control-plane-api: an upload carrying the pass box prepares each pinned runtime image for the Containers runtime first, and fails the push with Cloudflare's reason when it cannot.
  adapter-cloudflare: the supplied pass box fails a pass whose container stops before it reaches its door, or has not reached it within two minutes, naming why, instead of leaving it to wait out its lease.
- 5928fc6: The egress gate, packaged for no upload yet: contracts gains zero-import `./egress-gate` and `./outbound-match` subpaths (`matchesOutboundHost` moved unchanged into a module that imports nothing, still re-exported where it was), the gate imports through it, and the platform entry emitter builds it into a self-contained module that exports `defineEgressGate` alone.
- 5f53598: A scope supervisor's refusal of a custom forward naming a scope-class member reads the class the facet runs (`defineScopeFacet`), so it holds whatever object form `defineScopeDO` serves.
- b67a57d: Skip an owner seat whose role belongs to a different scope type while still provisioning the scope and reconciling its projections.
- Updated dependencies [311de1a]
- Updated dependencies [2f55e01]
- Updated dependencies [dc9c57e]
- Updated dependencies [5928fc6]
- Updated dependencies [3015eff]
- Updated dependencies [30a6a69]
- Updated dependencies [c13182e]
- Updated dependencies [83f01d3]
- Updated dependencies [7c49b08]
- Updated dependencies [009aec8]
- Updated dependencies [fb6fde9]
- Updated dependencies [07bb24f]
  - @substrat-run/model-view@0.9.0
  - @substrat-run/contracts@0.235.0
  - @substrat-run/kernel@0.242.0

## 0.241.0

### Minor Changes

- dc779dc: Package the delivery broker's facet: `bundleBrokerFacet` in the CLI bundles the platform's broker from the packages a vertical pins into one module, and `brokerFacetCodeFrom` in adapter-cloudflare reads it for the broker supervisor. Nothing carries it in a push or a local run yet.
- 227a670: `peerReadEvidence` reads out each revocation in a `PEER_READ_MODEL=compare` window: how long the key was still seen wrong and when a cold read first agreed, both timed from the first comparison that saw the refusal, against K-72's 240 s estimate (`PEER_REVOCATION_ESTIMATE_MS`) and D-77's 300 s bound.

### Patch Changes

- cf6b19a: Add the egress gate's entrypoint (`src/egress-gate.ts`), bound nowhere: a facet's call judged by host and method with contracts' `judgeEgress`, an admitted call handed on unchanged, and a refusal answered 403 with nothing sent.
- 7c081e4: A scope supervisor forwards only the scope class's written RPC surface (`SCOPE_RPC_METHODS`) and the methods a facet bundle adds. It no longer forwards the class's private helpers, which a surface read off the prototype included. The facet's own door checks the same list. `defineScopeSupervisorDO` refuses a custom `forward` that names a member of the scope class.
- Updated dependencies [0cd0ce5]
- Updated dependencies [dbb0db4]
- Updated dependencies [cf6b19a]
- Updated dependencies [a0bcbf3]
- Updated dependencies [6330a09]
- Updated dependencies [b317e75]
- Updated dependencies [fe47c84]
  - @substrat-run/contracts@0.234.0
  - @substrat-run/kernel@0.241.0

## 0.240.0

### Patch Changes

- @substrat-run/kernel@0.240.0

## 0.239.0

### Minor Changes

- 469e099: The directory answers a sending broker's `subscribers` (`ControlPlaneDO.relaySubscribers`): each install in the tenant that imports the type from the caller's app, with the receiver policy its running version declares. The router's supervisor entrypoint gains a `subscribers` method, held as `relay` is, so it answers nothing yet.

### Patch Changes

- Updated dependencies [afbf6a0]
- Updated dependencies [469e099]
  - @substrat-run/contracts@0.233.0
  - @substrat-run/kernel@0.239.0

## 0.238.0

### Minor Changes

- 354b35d: A fixed cadence is counted per tenant (K-69, #3540). A scope object's scope-work points for a declared schedule's work say whether the sweeper's pass ran it on its cadence or the scope's own due alarm did (`substrat.scope_work.trigger`, blob 8, stamped only where the due alarm can run), the kernel exports the rule a reader applies (`isFixedCadenceWork`), and staff read each tenant's rows per day with the cadence's share apart at `GET /meters/scope-work`, live from the scope-work dataset.

### Patch Changes

- Updated dependencies [354b35d]
- Updated dependencies [96a37a4]
- Updated dependencies [1c447c8]
  - @substrat-run/kernel@0.238.0
  - @substrat-run/contracts@0.232.0

## 0.237.0

### Minor Changes

- 33fcd4c: The delivery broker's queue has two moves, each recorded in Audit: resume a paused receiver now (its next send is still the one test message, and a failure pauses it again for twice as long), and send a message waiting on its retry now (its attempts kept, never ahead of an earlier message with its ordering key). The dashboard offers both on an app's Data › Delivery page to the team's owner or admin.
- 26f8b71: A probe for the tenant copy alarm (#3540): `SCOPE_COPY_OWNER_TENANTS` names the tenants whose copy cleanup runs from their own alarm while `SCOPE_COPY_OWNER` is unset, and the scheduled pass keeps sweeping every tenant as their fallback. For those tenants, each copy handoff their object acknowledges and each copy the alarm or the pass looks at leaves a receipt, kept as evidence where `TENANT_DUE_INDEX` is bound; a run that looks at no copy leaves none, and a receipt that fails to record never fails the work, so a missing receipt does not prove the work did not run. adapter-cloudflare: `scopeCopyOwnedByTenant` and `scopeCopyOwnerTenants`; `defineTenantDueWorkDO`'s `owned` is also given the tenant, and it takes an optional `onEnsured` receipt hook. control-plane-api: `sweepScopeScriptCopies` takes an optional `onCopy` observer. Unset, nothing changes.
- e52d388: Open sign-up for a generated entry (`substrat.entry.signUp`): a stranger whose sign-in verified their address is let in with the role it names, and given the declared bootstrap shapes on the record its operation makes, only where nobody holds them yet (`grantEntityShapeUnheldIn`, `grantSignUpShapesLocal`, `bindNewcomer`, `workerDoor`'s `signUp`).
- b5f5616: `PEER_READ_MODEL=compare` reports every peer comparison with the path the read model answered from and its time, and `peerReadEvidence` judges a window of them for parity with the directory.
- f51992b: Track B (#3466): a scope's supervisor can check a relayed message's signed identity itself, behind `SUBSTRAT_SUPERVISOR_SIGNED_RELAY`, off by default.

### Patch Changes

- ec6d857: Add `DELIVERY_BROKER_LIVE_TENANTS` for production installs whose running version has the platform broker, without replacing existing live selectors. It defaults to off and accepts only explicit tenant IDs. Team issuers and apps without verifiable broker support keep their previous delivery mode.
- a58ad25: A supervised delivery broker serves its queue read (`deliveryQueue`) without arming its alarm first, as it serves its other reads.
- 9419c6f: A supervised delivery broker refuses a relayed envelope (`acceptRelayed`) naming another tenant than its own, before it reaches the facet.
- d2c5371: Allow one connector connection to use its own sweep alarm with `CONNECTOR_SWEEP_OWNER=connection:<id>`. The pass still takes other connections and covers an unavailable pilot alarm. The pilot log identifies which path recorded its result.
- 4b8adfc: Expose a staff-only read of the per-tenant directory cut-over gate. It reports whether a flip on is ready, blocked, already on, or draining without changing directory ownership. A skipped or truncated route comparison now blocks a flip on.
- c08b4b2: Allow a tenant-alarm copy cleanup probe for one explicit `tenantId:scopeId` pair. Both expired claims and eligible retries stay in that scope. The reserve pass continues to cover all scopes and can finish the selected copy after rollback.
- e8470fd: Allow one tenant to try the tenant due index's note-before-arm order with `TENANT_DUE_INDEX_NOTE_FIRST_TENANT` and index notes enabled. New pilot arms require a fresh acknowledgement. Removing the selection restores arm-first and keeps the stamp ordered across the change. The reserve pass stays available.
- Updated dependencies [ac552d3]
- Updated dependencies [394123b]
- Updated dependencies [33fcd4c]
- Updated dependencies [5df48d4]
- Updated dependencies [e52d388]
- Updated dependencies [eb876b3]
- Updated dependencies [c6dc32b]
- Updated dependencies [c08b4b2]
- Updated dependencies [fedc0b9]
- Updated dependencies [f51992b]
  - @substrat-run/kernel@0.237.0
  - @substrat-run/contracts@0.231.0

## 0.236.0

### Minor Changes

- aa83d58: The delivery broker's queue can be read: what it still owes each receiver, each receiver's pause or slow-down and when it ends, and the oldest waiting messages with why each waits (due, retry, ordering, paused, slowed, expired). The tenant's owner or admin sees each message's content, the platform's staff do not. The dashboard shows it on an app's Data › Delivery page, above the dead letter.
- da38438: The delivery broker can run as a facet behind a supervisor that holds its alarm and the platform's bindings (`defineDeliveryBrokerSupervisorDO`, `defineDeliveryBrokerFacet`); used by no deployment, and the broker class as an object refuses storage a supervisor served.

### Patch Changes

- 572cde1: Await the tenant alarm handoff after committing a scope-copy ledger change when `SCOPE_COPY_OWNER=tenant`, so the directory RPC stays open until the tenant has accepted the work. The scheduled handoff still picks up work if the immediate handoff fails.
- Updated dependencies [aa83d58]
  - @substrat-run/contracts@0.230.0
  - @substrat-run/kernel@0.236.0

## 0.235.0

### Minor Changes

- f57b9ba: A supervised scope's facet now gets the platform's switches with each call and reaches the platform through its supervisor: the drain kick, its delivery broker and the sweeper's purge run, each pinned to the scope's own tenant and object. The platform secret stays in the supervisor. Scope work and the control plane's reads stay off in a facet.
- 560f4b5: A vertical that serves its scopes through the supervisor (`substrat.entry.scopes: "supervised"`) can
  now be pushed to a control plane that says it ships the scope facet: `substrat push` carries the
  facet as a Text module, and the upload binds the Worker Loader that loads it. No control plane says
  so yet, so such a push is still refused everywhere, as before.
- 4277fa5: Say whether the tenant due index covers what the scheduled pass's handoff check rescues (K-69's safety net). A tenant's due-work object's `ensure` now reports what it held before the check (`heldEarliestAt`, `unarmed`) and the earliest of those rows once the check lowered any (`heldDueAt`), which a rescue is judged by, the index answers a read of given tenants' rows (`rows`), and `tenantDueCoverage` / `readTenantDueIndexRows` judge each rescued tenant `covered`, `late`, `missed` or `unread`. The control plane binds the index, and with `TENANT_DUE_INDEX_NOTES=on` (off by default) its objects note into it and each handoff site logs that reading; it moves no work.
- b1c3a12: Keep the evidence the reserve's retirement waits on (K-69's safety net, #3540). The tenant due index object now keeps 90 days of what the scheduled pass's coverage readings and the nudge reported (`record`, `evidence`; `coverageEvidence` and `nudgeEvidence` turn a report into a record): a tally per UTC day and source, and the tenants each named, up to 100 a day per source. With `TENANT_DUE_INDEX_NOTES=on` (off by default) the control plane records each reading beside its log line, and staff read the range at `GET /tenant-due/evidence?since=&until=` (the staff client's `readTenantDueEvidence`), which answers 501 where no index is bound. It records and reads only; the reserve pass is unchanged.

### Patch Changes

- 450c0c7: The directory cut-over gate (K-68 step 3e) refuses a flip unless the tenant's last finished comparison read every table the flip freezes in (#3842). A comparison run fixes its tables when it starts, so a table the dual-write switched on while the run walked was never compared for a tenant the run reached afterwards, yet that tenant passed the gate's "finished after every table" check. `DirectoryCutover.refusal` now reads the comparison's receipt (`DirectoryVerify.receiptOf`) and refuses, naming the tables, when any `CUTOVER_TABLES` entry is missing from it, and refuses "compare again" when no row keeps the tables it compared (it finished in an earlier run). No switch or flag changes, and no tenant is flipped.
- 9398f79: A mail-in address request's allowlist is cleared once the request settles (#3374). Every settle (applied, refused, given up, settled inert on a preview, or settled "not carried" by a copy) replaces `allowlist` with the `_substratCleared` marker in the transaction that records the outcome, and keeps `action`. A broker handoff passes it on already cleared. A request with no allowlist is left as written. The list itself stays on the platform's address record. Kernel: `clearSettledIntentIn`, `clearedIntentPayload` and `clearedMailInPayload`, beside the email ones; `clearSettledEmailIn` is unchanged.
- 3a2e290: Run K-69's tenant due nudge from the control plane's scheduled pass behind `TENANT_DUE_INDEX_NOTES=on` (off by default): at the head of each pass, before the handoff checks, the tenants the index selects as overdue past the hour (at most 500 a pass) are asked to re-check themselves, and one line logs the index's lag and what the nudge did. The handoff checks stay as the reserve and rescue whatever the nudge did not reach. The nudge's own description now says where it runs.
- Updated dependencies [3c6fc24]
- Updated dependencies [ac408ee]
- Updated dependencies [8b9ef34]
- Updated dependencies [521a201]
- Updated dependencies [9398f79]
- Updated dependencies [560f4b5]
  - @substrat-run/contracts@0.229.0
  - @substrat-run/kernel@0.235.0

## 0.234.0

### Minor Changes

- 8b0e3a1: K-68 (directory split), step 3e: `ControlPlaneDO.directoryTenantCutoverParity` now also answers `coverage`. For the tables the tenant's flag froze in, it says whether the tenant's last finished comparison actually read them: `verified`, `differs`, `incomplete` (with the tables it is not shown to have compared) or `none`. A comparison run fixes its tables when it starts, so a table the mirror switched on during the run is never read in it, yet the run can still admit a flip that freezes the table in. The flags then agree while that family's rows were never compared. The read uses only the comparison's own receipt, writes nothing, and changes no dispatch, flag or gate.

### Patch Changes

- Updated dependencies [e047994]
- Updated dependencies [771d729]
  - @substrat-run/kernel@0.234.0
  - @substrat-run/contracts@0.228.0

## 0.233.0

### Minor Changes

- 4ff7ea5: K-68 (directory split), step 3e: `ControlPlaneDO.directoryTenantCutoverParity` gives one tenant's standing in the registry-against-directory cut-over parity — `parity`, `record-pending` (the flip is not recorded yet), `no-evidence` (neither side holds a flag or a record, with whether the directory knows the tenant at all), or `drift` — with both sides' rows. The fleet page lists drift only, so it could not tell a tenant in parity from one with nothing to compare. It reads both sides and writes neither, runs only when asked, and changes no dispatch.

### Patch Changes

- @substrat-run/kernel@0.233.0

## 0.232.0

### Patch Changes

- Updated dependencies [918f7dc]
  - @substrat-run/kernel@0.232.0

## 0.231.0

### Minor Changes

- e273102: K-68 (directory split), step 3e, the sixth family: a tenant flipped to its own directory object now also mints, revokes, spends and restores its connect links there first, and reads and lists them there. The rest of a connection (its record, credential, sealing keys, connector state and grants) is still the directory's. A tenant flipped before this release keeps its connect links in the directory until it is flipped off and on again. Off unless `DIRECTORY_CUTOVER` is `on`.
- 65ad95f: A generated entry can serve its scopes through the platform's supervisor, with the app's modules running in a facet that has no network: declare `substrat.entry.scopes: "supervised"`. It is off by default, and an entry that declares nothing is rendered exactly as before. A supervised entry serves new scopes only: an object that already holds a scope is refused on every call. The facet module is derived from the provision module when the bundle is built (`renderScopeFacet`), and `scopeFacetCodeFrom` reads its bundle from `SCOPE_FACET`. `substrat push` does not ship the facet yet, so no deployed app can opt in.
- a434960: A tenant's due-work object can note the due index before it arms its alarm (`indexOrder: 'note-first'`, K-69's order); the default order is unchanged.

### Patch Changes

- 4b04443: The uploader can bind the delivery broker's delivery-events stream on every pushed app (#3472), behind the control plane's `BROKER_DELIVERY_LAKE_STREAM`, which is unset by default. The setting names the stream as `<stream id>@<schema identity>`. The uploader binds the stream only when that identity matches the schema the build ships (`brokerDeliveryLakeReadiness`, `BROKER_DELIVERY_STREAM_SCHEMA_ID`), so a stream made from an older schema binds nothing. A broker whose binding is absent or not a stream records none of its delivery events, as before.
- Updated dependencies [4b04443]
- Updated dependencies [0bb7447]
  - @substrat-run/kernel@0.231.0
  - @substrat-run/contracts@0.227.0

## 0.230.0

### Minor Changes

- 7f2a326: The delivery broker records its own delivery events (retries, slow-downs, dead letters and what became of them, a receiver's pause) for a lake stream of their own, in the transaction that decides each, when the store is opened with `deliveryEvents` (#3472).
  The broker Durable Object records and ships them from its alarm only when the app's script binds `SUBSTRAT_BROKER_DELIVERY_LAKE`, and nothing binds it yet (#3472). A hosted app cannot add that binding itself, because push refuses the reserved `SUBSTRAT_` name and any Pipelines binding. Turning the stream on for hosted apps needs the platform to supply the binding, and `env-provision` to provision this lake.
- 466355b: A version records `bundleDigest` (never accepted from a publish request: hosts store `storedVersionInput`), the sha256 the control plane takes of the module bytes it receives at a push, before it uploads them. A staff admission records the digest it vouched for, and every upload from a version's archive script re-hashes the bytes it reads back and logs what it found. With `bundleAdmission: 'enforce'` (off by default) an upload of other bytes is refused, and so is a listed app's version pushed before the digest, at admission, promote and listing (#3612).
- 757a159: Container passes (D-85): a job declared in `substrat.jobs` with `placement: "container"` runs its passes in a platform-supplied container on a curated runtime. `substrat push` bundles each pass into the release, and the upload adds the pass box that starts the container and serves the pass its run, steps, files and end through the app's own scope host. A job may declare `publicRead` (D-86): GET and HEAD to public hosts with no credentials, capped and logged. `PERMISSIONS.md` renders each job's system grant beside the schedules'.
- f07af36: K-68 (directory split), step 3e, the fifth family: a tenant flipped to its own directory object now also links and unlinks its identity links there first and resolves and reads them there, the scopes' identity projection included. The cross-tenant login reads still read the directory's copy. A tenant flipped before this release keeps its identity links in the directory until it is flipped off and on again. Off unless `DIRECTORY_CUTOVER` is `on`.
- b58c8e8: K-68 (directory split), step 3e: `ControlPlaneDO.directoryCutoverParity` compares the registry's record of each tenant's cut-over flag with the directory's, a page at a time, and names every tenant that does not agree (missing, behind, ahead, differs, or a registry record with no flag), telling a record still on its way from drift. It reads both sides and writes neither, runs only when asked, and changes no dispatch.
- 4fd000f: A peer call from a named environment of an app now reaches the same environment of the app it calls (D-83): `staging` calls `staging`, `qa` calls `qa`, and production calls production as before. An app with no environment of that name answers nothing, and production is never called in its place. The call needs no connections of its own and causes no outside effects at the other end. A preview that no environment names still cannot make peer calls.
- 81b38e0: `defineScopeSupervisorDO` and `defineScopeFacet`: a scope served by a platform supervisor, its code a facet loaded with no network and an empty env (Track B). Used by no deployed scope; the scope class now refuses storage a supervisor served.
- d19b592: A tenant due index for K-69's safety net (#3540). `defineTenantDueIndexDO` keeps one row per tenant with the earliest time any of its due-work rows is due. It selects the tenants overdue past the hour a bounded page at a time (`overdue`), and says how far behind they are (`lag`). Both are reads: nothing is woken, armed or run. `defineTenantDueWorkDO` takes an optional `index`, which it notes its earliest row into after every arm and clear. A failed note is logged and never thrown. Without `index`, nothing changes.
- 0cf0a00: The nudge for K-69's safety net (#3540). `runTenantDueNudge` reads the tenant due index's overdue selection a bounded page at a time and asks each selected tenant's due-work object, once per run, to re-check itself with the new `recheck`. The object judges its own rows and alarm: it arms a lost alarm, drops a kind its deployment no longer owns, refuses a tenant it does not hold, and notes what it found, which corrects a stale index row. Nothing calls it, so no deployment's behaviour changes.

### Patch Changes

- e2bf691: The broker Durable Object sends its exact counts to `SUBSTRAT_BROKER_LAKE` in the directory stream's shape (snake_case fields, epoch-ms times, `row` as an object, `bytes`), so a stream bound there accepts them; it sent them camelCase with ISO times before (#3472).
- Updated dependencies [5417126]
- Updated dependencies [7f2a326]
- Updated dependencies [466355b]
- Updated dependencies [757a159]
- Updated dependencies [741944d]
- Updated dependencies [4fd000f]
- Updated dependencies [3722dcf]
- Updated dependencies [82d72a7]
- Updated dependencies [b8db919]
- Updated dependencies [3dfbdc0]
  - @substrat-run/contracts@0.226.0
  - @substrat-run/kernel@0.230.0

## 0.229.0

### Minor Changes

- 6611c38: The lake can be a subscriber of the delivery broker (K-74, #3472). This is off by default. When the platform says so on a live scope's wake, the scope hands its events off owed to the lake as well as the recorder. The broker's lake receiver (`lakeEventReceiver`, `LAKE_RECEIVER`) asks the platform to ship that scope's events through the drain's own read, seal, ship and stamp. It counts the delivery done once the scope has stamped the event shipped, so an event already shipped by the drain is never asked for or shipped again. A platform that does not hold the lake for the broker answers `not-owned`, and the event stays the drain's. The pass skips a scope whose shipment it hands to its owner (`eventDrainDelegate`). `brokerLakeContractSuite` holds the same on both adapters. The control plane's switch is `DELIVERY_BROKER_LAKE`, off by default.
- c5e1e81: A push to a named environment that has never served from a script of its own (`preview create --tag <name>`) is now judged by the migration and permission checkpoints against the version its preview serves, before anything is copied (D-83). Answer a refusal with `--version-id <id> --ack-permissions --ack-migrations --review <token>`, which binds the version already pushed. The acknowledgement is recorded with that environment's bind alone. Production and ordinary previews are unchanged.
- 7560d7e: A declared job run's end is a kernel-authored `job.run-ended` event on the scope's outbox (D-85), written in the same transaction as the write that ends the run, so a consumer hears each end exactly once and never of an end that rolled back. Its entity is the run (`job-run`), and its payload carries the module, job, instance, status, the definition version the run started in, its numeric counters and, on a failure, its last error, never the start payload. Only runs started through `ctx.jobs.start` announce an end. `jobStartContractSuite` holds both hosts to one event per end.
- 7973d74: A module declares its jobs (`ModuleRegistration.jobs`: definition version, start key, payload schema), and an operation starts or joins a run with `ctx.jobs.start` inside its own transaction (D-85). A run records the definition version it started in. A declared run with no handler fails on its record rather than staying due. On a Durable Object scope with `SUBSTRAT_PURGE_DUE=event` on, once the sweeper's pass has handed the scope its due work, the scope's own due alarm drives declared runs; with the switch off the sweeper's pass drives them, as it does every job run. `jobStartContractSuite` holds both hosts to the start and the drive through `runDueJobs`; the alarm wiring is held by adapter-cloudflare's workerd alarm tests.

### Patch Changes

- a55feb3: A scope asks for its provision reconcile again on a later wake when its ask gave up, or was answered for another version because the drain ran before the promote's serving pointer moved, at most three times a version. The on-wake handler writes its receipt as its own actor, `RECONCILE_ON_WAKE_ACTOR`, so the admin log says whether the scope's ask or the batched pass reconciled an install, and the dashboard names that actor.
- Updated dependencies [6611c38]
- Updated dependencies [c5e1e81]
- Updated dependencies [7560d7e]
- Updated dependencies [7973d74]
- Updated dependencies [c5172a4]
  - @substrat-run/kernel@0.229.0
  - @substrat-run/contracts@0.225.0

## 0.228.0

### Minor Changes

- 2234c6e: A child scope's store is reached through its parent's door (#2995, K-64): `getChildScopeStore` judges the parent link as `getChildScope` does, then spends a proof the same person minted in the child. The direct `getScopeStore` now refuses a child reached through its parent only on the Durable Object host too, as the pure host already did, and `childScopesContractSuite` holds both on both hosts.

### Patch Changes

- Updated dependencies [2234c6e]
  - @substrat-run/kernel@0.228.0

## 0.227.0

### Patch Changes

- Updated dependencies [9fb1665]
- Updated dependencies [8803a2e]
- Updated dependencies [f35dee5]
  - @substrat-run/contracts@0.224.0
  - @substrat-run/kernel@0.227.0

## 0.226.0

### Minor Changes

- 057f0f6: K-68 (directory split), step 3e, the fourth family: a tenant flipped to its own directory object now also grants and revokes its entitlements there first and reads them there, the scopes' projection and one tenant's meters included. A tenant flipped before this release keeps its entitlements in the directory until it is flipped off and on again. Off unless `DIRECTORY_CUTOVER` is `on`.
- 2bb922f: The router records how it read the route of each request it routes (a hostname that resolves to nothing is answered 404 and recorded nowhere, as before): `routeMode` (`off`, `compare` or `on`, and `off` when the read model is not bound) and `routeSource` (`memory`, `kv` or `directory`) on its request line, and as `ROUTER_REQUEST_POINT.routeMode` and `routeSource` (blobs 13 and 14) on its datapoint. A datapoint written before reads both as `''`. `createReadModelRouteResolver` takes an optional `observe` callback that is told each resolution, `RouteResolution` and `DIRECTORY_RESOLUTION` are exported from `/routing`, and `readModelRouteRead` now reports `memory` whenever the isolate answered without KV or the directory (the route's read-model entries already in memory, or a directory answer it remembered, which may be for a route KV does not hold), keeping `kv` for an answer that read Workers KV.

### Patch Changes

- 0014341: Check the control plane's mode before handing off new intents from a scope still in shadow. An intent queued just after a live switch can now reach the broker's live receiver before the scope's next scheduled wake.
- 4672ad5: A key granted after an install was provisioned now reaches the install's scope when the vertical keeps no owner of record. The reconcile that the sweep and `substrat scope provision` run for such a vertical refreshes the scope's entitlements, but only where the scope already enforces them. A scope's health answer now carries the keys projected into it. `substrat scope status` lists them next to the workspace's keys and names any difference, and `substrat entitlements grant` and `revoke` say how to apply the change to running installs (#3721).
- Updated dependencies [ac7d2b2]
- Updated dependencies [74f641d]
- Updated dependencies [21c6884]
- Updated dependencies [ded5691]
- Updated dependencies [2bb922f]
  - @substrat-run/contracts@0.223.0
  - @substrat-run/kernel@0.226.0

## 0.225.0

### Patch Changes

- 1b5e68b: A role refused because a seat stored before holders were recorded (#2480) blocks it now says why the platform will not decide that seat's holder, and offers only the remedies that fit. A restore, including a preview's fork, names the scope its data came from as the one holding the seat, and a promote's refusal names the scope it quotes (#3721).
- Updated dependencies [1641e0e]
- Updated dependencies [1b5e68b]
- Updated dependencies [4679062]
  - @substrat-run/contracts@0.222.0
  - @substrat-run/kernel@0.225.0

## 0.224.0

### Minor Changes

- b6b62e1: The staff broker shadow comparison takes an optional `scopeId` and a lower commit-time bound `since`, applied on both sides before their limits and named back in the answer's `filter`; a deployment that answers without the filters it was asked for is refused (501) rather than shown as filtered (#3684).
- a7b79c7: The Auth Server's mail journal is compared with its delivery broker in shadow (#3695): the drain's pending read tells a deployment its broker mode (`listPlatformRequests` takes it), the issuer hands each new mail intent to its broker with ids and times only, and its deployment answers the staff comparison at `/internal/delivery-comparison`. `@substrat-run/adapter-cloudflare/delivery-broker` exports the broker class on its own, for a deployment that runs no scope object.
- 0710de6: Stop re-delivering a lifecycle hold that a scope's deployment has already acknowledged on every scheduled pass, behind `LIFECYCLE_OWNER=tenant` (off by default). A lifecycle receipt now records the deployment that acknowledged it. The heal delivers nothing to an acknowledged hold whose scope is still served there, and hands one whose scope has moved since (or whose receipt names no deployment) to its `lifecycleRetryOwner`, where `retryLifecycle` delivers it to the deployment that serves the scope now. A hold not acknowledged yet, and tenant-record asks, stay in the heal.
- 5a30349: Let a tenant's alarm make a scope's first lifecycle delivery after a directory restore, behind `LIFECYCLE_OWNER=tenant` (off by default). The scheduled pass's lifecycle heal hands each live scope that has acknowledged nothing in the restored epoch to its `lifecycleRetryOwner` instead of delivering it, and `retryLifecycle` delivers it; one that fails is retried on the directory's back-off from then. Holds and tenant-record asks stay in the heal.
- c860c25: An install of a listed app is told about the update it was given within the major its script serves, with K-33's badge and the date it landed, after its version pointer has caught up too (K-65, #3539). A release into an earlier major records the version it replaced and when (`released` on its `earlier_majors` entry); the newest major's update is the `prod` move onto what its script runs. `GET …/scopes/:scopeId/release-notice` answers `update.at`, the kernel exports `releaseNoticeVersionIds`, and the dashboard's notice names the date. No update from another major, none from before the install was created, and nothing for the installer to approve.
- 5c87f3b: The router asserts the client's coarse geo to the vertical (#3708): `x-substrat-geo-country` (ISO 3166-1 alpha-2), `x-substrat-geo-region` (ISO 3166-2) and `x-substrat-geo-continent`, read from `request.cf`, which a dispatched worker cannot read. Contracts gains `routedGeo`, `routedGeoHeaders` and `routedGeoFromHeaders`; adapter-cloudflare gains `cloudflareRoutedGeo`; vertical-host gains `readRoutedGeo`, trusted on `readRoutedNode`'s terms. No city, coordinates, postal code or network.

### Patch Changes

- fd5398e: A scope whose tenant is in shadow or live mode now hands the delivery broker its on-wake `provision-reconcile` ask right away. Before, the ask waited for the scope's next commit. In shadow, the comparison counted it as delivered by the drain alone until then (#3704).
- Updated dependencies [1bbc33e]
- Updated dependencies [72ae27c]
- Updated dependencies [95aebd0]
- Updated dependencies [b6b62e1]
- Updated dependencies [5b5400d]
- Updated dependencies [b38a31b]
- Updated dependencies [a7b79c7]
- Updated dependencies [c860c25]
- Updated dependencies [5c87f3b]
- Updated dependencies [fde5b4a]
  - @substrat-run/contracts@0.221.0
  - @substrat-run/kernel@0.224.0

## 0.223.0

### Minor Changes

- 0092dbe: A named environment given connections of its own (D-83, #3530 step 6) now sends Scrive's signing requests through a Scrive account of its own, and never the tenant's, which is production's. `ConnectorContext.connection(provider, { own: true })` opens the delivering scope's own connection alone, and `deliveryConnectionOf` and the control plane's Scrive dispatch take the same option. `HostAdmin.connectionSealingKeys` takes the scope the keys are for, and such an environment's scope seals to its own connection of a provider in place of the tenant's (`sealingKeysForReach`), on the pure host's `sealToConnection` and on every projection a hosted scope is handed. The upsert relay stores a Scrive account as the environment's scope's own (`scopeOwned.environmentOwnable`) and still refuses one for an install's scope. `environmentOwnableConnectionDoor` opens Scrive's sweep and callback through the scope the ledger names while it may make effects, and Scrive's door passes that scope (`open({ scopeId })`). An install's sealing, dispatch, sweep and callback do not change.
- 1c6cc6c: A sibling beside the home scope of an app that declares scope types is refused (K-64, #2993). `ProvisionScopeInput.sibling` marks a scope another scope of the app asked for beside itself (`provision-sibling`, `POST /tenants/:tenantId/scopes`). For an app with declared types, by the host's own declaration or, on a module-less coordinator, its deployed version's, such a sibling is a second home scope, and both hosts refuse it in the directory write's own unit as they refuse a second install: `conflict` with reason `sibling_of_home` (`SIBLING_OF_HOME_REASON`). A new scope there is a child of the home scope (`provision-child`). The drain settles the refusal `failed` at once, and the scopes route answers it as a 409. An app that declares no types provisions its siblings as before.
- 8735d23: Let a tenant's alarm retry a failed lifecycle delivery, behind `LIFECYCLE_OWNER=tenant` (off by default). A delivery that fails makes its retry due on the tenant's object, which delivers it again on the directory's back-off, and the scheduled pass's lifecycle heal only hands over the scopes it finds owed a retry. A host takes the owner as `lifecycleRetryOwner` and runs a retry with `retryLifecycle`.
- caee39f: Let a tenant's alarm heal a platform hostname left off `active`, behind `HOSTNAME_HEAL_OWNER=tenant` (off by default, and apart from `HOSTNAME_OWNER`). A status write that leaves one off `active` makes the heal due on the tenant's object, and the scheduled pass's hostname reconcile only hands over the platform hostnames it finds owed one.

### Patch Changes

- b04fb53: A hosted connector delivery is routed into one platform intent, however many passes read it due (#3676).
- Updated dependencies [5d5f3ed]
- Updated dependencies [289cd2f]
- Updated dependencies [1aa89fd]
- Updated dependencies [0092dbe]
- Updated dependencies [1c6cc6c]
  - @substrat-run/contracts@0.220.0
  - @substrat-run/kernel@0.223.0

## 0.222.0

### Minor Changes

- f8dc58a: An erasure at the app a tenant's people come from reaches every app that takes its people from it (K-63). The control plane's subject erasure asks each dependent's door (`/internal/people/erase`, which `workerDoor({ people })` serves, and `devPeople().erase` locally) to remove the person's login and seat rows, the roles seated for them and their logins' links. The receipt's new `dependents` names each one and its outcome; one that does not answer is `outstanding`, kept by the platform and asked again by the scheduled pass until it answers, and never reported as erased before then.
- b77e15d: K-68 (directory split), step 3e, the third family: a tenant flipped to its own directory object now also creates its organizations there first and reads them there, and a membership or grant naming an org is judged against the object's own organizations. A tenant flipped before this release keeps its organizations in the directory until it is flipped off and on again. Off unless `DIRECTORY_CUTOVER` is `on`.
- 02720ce: K-68 (directory split), step 3e, the second family: a tenant flipped to its own directory object now also reads its memberships, tenant-level grants and removal fences there and writes them there first, with the one directory written after it as the fallback. A flip records which tables it moved, so a release that moves another family never widens a tenant already flipped. Off unless `DIRECTORY_CUTOVER` is `on`.
- a0bb1cc: K-68 (directory split), step 3e: a tenant whose last comparison verified, with the dual-write on, can be flipped so that it reads its role definitions from its own directory object and writes them there first, with the one directory written after it as the fallback. While a tenant is flipped, the directory refuses any other write of its role definitions, and the dual-write leaves those rows alone in the object. Flipping it back drains every write the object made first into the directory before reads return there. The flag is kept by the directory and recorded in the registry; staff read it at `GET /api/directory-split/cutover` and flip it at `POST /api/directory-split/cutover/:tenantId`. Off unless `DIRECTORY_CUTOVER` is `on`.
- 7bea491: An earlier major of a listed app takes additive releases on its own script (K-65, #3539). The promote names the major (`earlierMajor`, `substrat promote --earlier-major <N>`), and the version's label must be in it. Every gate is judged against the version that major's script runs, in place of prod's: the ranking within the major, the strand gate and the scope types over the installs on that script, the review binding, both checkpoints and the export breaks. The release moves neither `prod` nor the newest major. The control plane uploads it onto that major's script in place, and records it on that major's entry alone, compare-and-set on what the release read. A release into an earlier major that does not name it is still refused with `earlier_major_release`, and its refusal now says how to name it.
  Kernel: `HostAdmin.promoteVersion`'s `earlierMajor`, `setVerticalServing`'s `earlierMajor`, `earlierMajorReleaseTarget`, `releasedEarlierMajorJson`. Control-plane client: `promoteChannel`'s `earlierMajor`, `PromoteResult.earlierMajor`.
- cf0db46: A delivery broker per (tenant, app, environment) (D-83, #3639). The scope of a named environment given connections of its own hands its messages off to that environment's broker, never production's, and every other preview or fork still hands off nothing. Production's broker keeps its name, `<tenant>/<app>`, and what it stores, with no step by anyone. Subject erasure reaches the environment's broker, and the dead-letter view, the delivery comparison, the shipped counts and the broker's telemetry name the environment, production when none is named.
- 232fb4b: A serve into a named environment is judged by the migration and permission checkpoints against the version that environment serves, not production's (D-83). A change to either is refused until it is acknowledged for that serve (`substrat environment serve <name> --version <id> --ack-permissions --ack-migrations --review <token>`), and the acknowledgement is recorded with that environment's serve alone: one given in another environment, or on a promote to production, never counts. A promote to production is unchanged.
- fadc634: A named environment can be given connections of its own (D-83, #3530 step 6), a provider's sandbox for instance, as a choice its owner makes per environment: `substrat environment effects <name> own-connections` (`PUT /verticals/:slug/environments/:name/effects`). Its scope may then store, bind, poll and charge through connections it owns, and a vertical-defined connector's routed event goes through them. It never uses the tenant's connections, which are production's, and every other outside effect stays off. Without the choice, or once it is taken back with `… none`, the environment causes no outside effects, as every preview. Production's connections and doors do not change.
- 06d2e26: The home scope (#3625, K-64): every (tenant, app, environment) has one, and `HostAdmin.homeScopeOf(tenant, app, environment?)` finds it without a scope id. Production's is the app's earliest live install in the tenant, so an existing install is its home scope with nothing to change; a named environment's is its own preview. An install (`install: true` on a provision, `POST /scopes` and the client, set by the dashboard's install and a manager's `provision-tenant`) is refused with `conflict` while the tenant already has the app's home scope. A new typed scope that names no parent is provisioned as a child of the home scope, and `provision-child` takes `parent: 'home'`. Nothing is moved into the home scope.
- 6430df5: Child scopes on the hosted path (#2995, K-64): the Durable Object host and the hosted directory keep a scope's parent link, a deployed vertical's scope object holds its own (`childOf` on `/internal/provision`, answered back), `getChildScope` opens there, and the control plane drains `provision-child`. Archiving a parent archives its children in one directory unit. Every control-plane reap path reaps a parent's children first, and the hosted directory refuses a parent's reap until they are. A new scope of a type other than `home` is refused without a parent, a copy excepted. `listScopes` filters by `parentScopeId`.
- b12899c: Let a tenant's alarm take a custom domain's issuance steps, behind `HOSTNAME_OWNER=tenant` (off by default). A bind or a verify that leaves a domain owed a step makes it due a minute on, the alarm polls it each quarter hour until it is active or failed, and the scheduled pass only hands over what it finds owed.
- d7e511e: A scope runs its work due by event from its own alarm, with no scope sweeper in between (#3540). Once a pass has left that work to the alarm, the alarm runs it through the vertical's own host, the one `mountPlatformSurface` registers under the new `SCOPE_DUE_HOST_KEY`, so the host's door still holds the tenant, the lifecycle, the kill switch and the rewind hold. Until then, or when a bundle gives the scope no host, the alarm asks the sweeper, as before. The sweeper's pass stays the safety net. Behind the same switch as before (`SUBSTRAT_PURGE_DUE=event`), off by default.
- fdfac61: Move hosted reaps and scope-copy ledger recovery to tenant alarms behind independent settings, both off by default. The scheduled pass checks and restores missed handoffs for switched phases. Reap deadlines and copy leases are checked again before acting.

### Patch Changes

- c2f3be6: `definePlatformSweeperDO`'s wire-up note no longer names a removed demo file.
- Updated dependencies [53a581f]
- Updated dependencies [06cf84b]
- Updated dependencies [69c325b]
- Updated dependencies [f8dc58a]
- Updated dependencies [7bea491]
- Updated dependencies [cf0db46]
- Updated dependencies [232fb4b]
- Updated dependencies [fadc634]
- Updated dependencies [06d2e26]
- Updated dependencies [6430df5]
- Updated dependencies [652bcd2]
- Updated dependencies [0b9b689]
- Updated dependencies [d7e511e]
- Updated dependencies [53755f7]
- Updated dependencies [7c1076e]
- Updated dependencies [fdfac61]
- Updated dependencies [f4e617e]
- Updated dependencies [7511bed]
  - @substrat-run/contracts@0.219.0
  - @substrat-run/kernel@0.222.0
  - @substrat-run/model-view@0.8.0

## 0.221.0

### Minor Changes

- 2ede5c9: A named environment can serve from a script of its own (D-83, #3530 step 4), so it can run another version than production without its data being copied on every push. `substrat environment serve <name> --version <id>` (`POST /verticals/:slug/environments/:name/serve`) uploads the version onto the environment's own script and moves its preview's data there once; every later serve, `preview create --tag <name>` included, replaces that script in place and moves only the version. `substrat environment rm <name> --delete-data` deletes an environment with its data. Production's script, installs and channel do not change, and a command that names no environment still means production.
- 70ec2b4: A schedule may declare `due: 'event'` (#3540, K-69): the operation that creates its work writes when it is due with `ctx.scheduleDue`, every run clears that date and writes the next, and the scope's alarm runs it through the sweeper's new `runScopeDue`. Until it has run once under that form, and wherever the switch is off, its `cadence` decides as before. Behind the same switch as purges due by event (`SUBSTRAT_PURGE_DUE=event`, `purgeDue: 'event'`), off by default.
- 160b373: Scope types on the Durable Object (#2993): one `ScopeDO` class fixes a scope's type in its own storage at provision and runs on each scope only its type's modules. The hosted host records the type in the directory, `provisionScopeLocal` and `/internal/provision` take a `scopeType` (answered back once fixed), and a copy or a sibling takes its source's type. A scope's record carries `scopeType` when it is not `home`. On both hosts, a role that a vertical declares on other scope types only is refused at the scope-role doors.
- 8cfaf7c: Scope types at push and promote (#2993 part 4). The permission registry a push carries now includes the vertical's declared scope types (`registry.scopeTypes`, left out when it declares none, so no existing permission digest moves). `substrat push` and the control plane refuse types that do not hold together, a type naming a scope store `runtimeNeeds.scopeStores` does not declare, and a declared scope store no type names. A module-less coordinator judges a provision of a vertical's typed scope by the types its deployed version declares, and records the type. A promote, or an in-place serve, of a version that leaves out a type some scope of the vertical holds is refused, whatever is acknowledged. The permission diff lists each scope type that changed, and `substrat promote` names the scope types each migration runs on.
- 05279ae: A scope-store call needs a proof an operation minted (K-64, #2996). A vertical declares the permission key each store operation is called under on its permission surface (`definePermissions({ stores: [{ binding, operations: { <operation>: '<key>' } }] })`); the keys are in `PERMISSIONS.md` and the permission digest, and `substrat push` refuses a declared scope store with no keyed operation. An operation calls `ctx.storeProof(binding, operation)`, which checks the key and records a proof in its own transaction, and host code passes it as the third argument of `getScopeStore(...).invoke(operation, input, proof)`. The store's door spends it on the scope's queue before the call (one call, by the same principal, within a minute) and refuses a call without one; the router refuses a call that carries none. Breaking for a caller of `StoreStub.invoke`, which now takes the proof.

### Patch Changes

- c35d74d: Child scopes on the pure host (#2995, K-64): a `provision-child` intent writes a scope's parent link, `getChildScope` lets a parent's host code call a child as a person, archiving or reaping a parent takes its children with it, and the Durable Object host refuses a parent link until it keeps one.
- Updated dependencies [dd87b4b]
- Updated dependencies [c35d74d]
- Updated dependencies [2ede5c9]
- Updated dependencies [70ec2b4]
- Updated dependencies [160b373]
- Updated dependencies [8cfaf7c]
- Updated dependencies [f1c0632]
- Updated dependencies [05279ae]
  - @substrat-run/kernel@0.221.0
  - @substrat-run/contracts@0.218.0

## 0.220.0

### Minor Changes

- fd1e996: An app has environments (D-83, #3530 step 3): production, which every app has and which is what runs today, and each name its owner puts on a tagged, pinned preview. `substrat environment ls`, `add <name>` and `rm <name>` and `GET/POST/DELETE /verticals/:slug/environments` list, name and unname them; `HostAdmin.listEnvironments` answers production first with no step by anyone. A named environment's preview stays pinned and is not reaped until the name is taken off. A command that names no environment still means production.
- 18dfdd1: The broker relay's scope ends (K-74, #3492): `relayScopeEnds(doors)` makes a relay's `exports`, `local` and `resume` from a host's own doors. A pushed event is read through the producer's own export read, applied through a pushed import that journals by event id and moves no watermark (so the pull path finds it a duplicate, and an event pushed ahead of an earlier one never makes the pull path skip that one), and a request's outcome is handed to its record operation, run as the system of the module the resume target names, under one idempotency key per request.
  `SqliteScopeHost` and `CloudflareScopeHost` gain `deliverPushedToPeer` and `relayScopeDoors`; the Cloudflare host also `importPushedLocal`, over the ScopeDO's new `importPushed`. Nothing is wired in a deployment yet.
  `ResumeTarget` now names its `module`. Contracts: `pushedImport`, `relayEventBody` and `relayResumeInput`.
  `brokerRelayContractSuite` takes `{ scopes: true }` and a fixture's `scopes` (`setUpRelayScopes`, `relaySenderMod`, `relayReceiverMod`); `createRelayTestNetwork` gains `useEnds`. Both adapters run the suite once more over real scopes.
- 03cfce7: An emitted event type can declare how it is delivered (`events.emits[].delivery`: an ordering key, a time to live, whether a repeat is safe), and a scope's handoff carries it to the delivery broker on both hosts. A message past its time to live goes to dead letter and is not resent. Each vertical's events and their delivery policy are generated into an AsyncAPI document.
- 5a7c352: A provider consent round started from an app is asked for by writing (K-58 step 6, #3374). The operation calls `requestConnect(ctx, { provider, returnUrl?, subjectRef?, ttlSeconds?, owner? })` after its permission check, and the worker redirects to `connectRequestUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId })`, the platform's own page, which reads the request out of the scope, spends it once and starts the round. No platform credential is used. `requestConnectUrl` is deprecated; the route it calls stays accepted until K-58 step 7.
- e359c69: K-68 (directory split), step 3c: the directory can backfill the rows it held before its dual-write was switched on into the objects they are placed in — the registry first, then each tenant — a page at a time through the dual-write's own apply path, so a backfilled row never overwrites a newer write or brings back a deleted one. It records per tenant whether it is filled, readable by staff at `GET /api/directory-split/backfill`. Off unless both `DIRECTORY_MIRROR` and `DIRECTORY_BACKFILL` are set; nothing reads the objects yet.
- b883c89: K-68 (directory split), step 3d: the directory can compare itself with the split's objects, owner by owner — every row by the same statement and digest on both sides, with a key still in flight reported apart from a difference — and, for a tenant whose rows agree, build its routes from its object and compare them with the ones the directory publishes, without publishing them. The report is per tenant, says when it last ran, and is readable by staff at `GET /api/directory-split/verify`. Off unless both `DIRECTORY_MIRROR` and `DIRECTORY_VERIFY` are set.
- d3fd2fe: An email intent can ask for its message to be cleared once it settles (#3568). `requestEmail` takes `clearOnSettle: true`, and `clearAlso` naming `fromName`, `attachments` or `about`. When the send is sent, refused, dead-lettered, settled inert on a preview or settled "not carried" by a copy, the kernel replaces its `subject`, `html` and `text` (and those fields) with a `_substratCleared` marker, in the transaction that records the outcome. The row keeps who asked, to whom, when and how it ended. A flagged intent is handed to the delivery broker already cleared. Kernel: `clearedEmailPayload`, `clearSettledEmailIn`, `CLEARED_EMAIL_MARKER`. The control plane's email handler accepts the new fields; deploy it before a vertical sends them.
- d8fbc54: A listed app takes no breaking promote within its major (K-65, #3539). A promote of a listed app is ranked by the rules `substrat changeset` writes with, and one ranked major, or one that cannot be ranked, is refused unless its semver major is greater than the version it replaces. No acknowledgement passes it, and a private app's promote is not judged.
  `@substrat-run/model-view/bump` is the classifier, moved from the CLI so a host can import it; `@substrat-run/cli` re-exports it unchanged.
  `substrat push` carries the vertical's `model.json`, `openapi.json` and `PERMISSIONS.md` verbatim in the manifest's new optional `artifacts`, and leaves them out with a warning when the stored manifest would pass the size bound. The control plane keeps them for a listed vertical only.
  Kernel: `releaseWithinMajorRefusal`, `breakingWithinMajorRefusal`, `majorOf` and `releaseArtifactsOf`. Both hosts refuse in the unit that moves the channel, where the listing is read. Contract tests: `listedReleaseContractSuite`.
- 48153f0: A purge schedule of `trash: { purgeAfterDays }` can be due by its trashed rows rather than an hourly pass (#3540, K-69): a scope arms its one alarm for its earliest due row, and the alarm asks its sweeper to run that scope's purges. Behind `SUBSTRAT_PURGE_DUE=event` (bound at upload from `VERTICAL_PURGE_DUE`) and the pure host's `purgeDue: 'event'`, off by default.
- 6eb94fa: Scope types on a host (#2993): `provisionScope` takes a `scopeType`, fixed for the scope's life. The pure SQLite host, given a surface that declares types, runs on each scope only its type's modules (migrations, operations, consumers, schedules). The Cloudflare host refuses any type but `home` until it runs them. New contract suites `scopeTypesContractSuite` and `untypedScopeTypeContractSuite`.
- 47b178c: A listed app's new major is served from a script of its own, beside the major it supersedes (K-65, #3539 part 2). The control plane's promote uploads it as a fresh script, `<stem>_m<major>`, and records the script the app was served from as an earlier major, with its end date: 90 days after the new major's first serve, or the later date stated with `substrat promote --earlier-major-ends <date>` (`earlierMajorEndsAt`). Every install of the earlier major stays on its script, with its data, and dispatches under that version's outbound hosts, peer calls and stores; new installs are born on the new major. An app that never releases a second major keeps its one script and name. This lifts the `new_major_unserved` refusal for a version the control plane can serve that way; a release into an earlier major than prod's is refused with `earlier_major_release`.
  Contracts: `Vertical.earlierMajors`, `earlierMajor`, `MAJOR_END_MIN_DAYS`, and `VerticalServingState.earlier`. Kernel: `HostAdmin.promoteVersion`'s `servesMajors`, `setVerticalServing`'s `supersede`, `ServingPointer.earlier`, `majorEndsAt`, `majorEndRefusal`, `earlierMajorsOf`, `supersededMajorsJson`, `SCRIPT_SERVING_VERSION_SQL`, `ON_EARLIER_MAJOR_SQL`, `EARLIER_MAJOR_RELEASE_REASON`. Control-plane client: `promoteChannel`'s `earlierMajorEndsAt`. Control-plane API: `majorServingRefFor`.
- f1ace58: ticket0 runs on a generated entry (#3524). `workerDoor` takes `services` (service accounts minted at provision, recorded in the identity directory, acted as with `door.service`), `ownerClaim`, `admitByAddress: false` and `unbind`, and hands a vertical's routes `door.caller`, `door.subject`, `door.liveReads` and `door.inviteDesk`. `renderEntry`, `pnpm lint:entry` and `substrat entry` read `substrat.entry.services` with the provision module's `SERVICE_ROLES`, and tell the host about them. `@substrat-run/adapter-cloudflare/client-context` exports `cloudflareClientContext` without loading `cloudflare:workers`. ticket0 serves the same routes as before, in the same order.

### Patch Changes

- e4efe22: An earlier major's end date is measured from the same instant its supersede is recorded at, so it is never a millisecond short of K-65's 90 days (#3539). `SupersedeMajor` now carries `supersededAt`, `supersedeMajor()` builds the pair from one instant, and both adapters record that instant and refuse an end under 90 days from it.
- Updated dependencies [fd1e996]
- Updated dependencies [18dfdd1]
- Updated dependencies [03cfce7]
- Updated dependencies [6ae1465]
- Updated dependencies [eca063b]
- Updated dependencies [5a7c352]
- Updated dependencies [d99ca35]
- Updated dependencies [7585f4b]
- Updated dependencies [d3fd2fe]
- Updated dependencies [96e37e5]
- Updated dependencies [d8fbc54]
- Updated dependencies [e4efe22]
- Updated dependencies [ad571cd]
- Updated dependencies [48153f0]
- Updated dependencies [2997564]
- Updated dependencies [6eb94fa]
- Updated dependencies [47b178c]
- Updated dependencies [a7adfc9]
  - @substrat-run/contracts@0.217.0
  - @substrat-run/kernel@0.220.0
  - @substrat-run/model-view@0.7.0

## 0.219.0

### Minor Changes

- 9290962: An attachment recorded `unsupported` is read again once the host has an extractor for its type (#1575 follow-up). Before, a file uploaded while a host had no extractor for it, such as a PDF uploaded before `pdfExtractor` joined `defaultAttachmentExtractors()`, stayed unsearchable for good: the backfill only queues attachments with no text row, and it runs once per scope.
  The job driver (`runDueJobs`) now starts a kernel job, `attachment-text-recheck`, whenever the host's extractor set differs from the one the scope's newest recheck was for. The set is keyed by the host's sorted extractor names (`attachmentExtractorSetKey`). A change back to an earlier set walks again too, so what a rollback recorded `unsupported` is read once the release that reads it returns, and a walk an earlier set began ends without work when a host with another set picks it up. The job walks the text rows `ATTACHMENT_TEXT_BACKFILL_BATCH` (200) at a time and queues extraction again for the `unsupported` ones an extractor of this host accepts. The others, such as an image no extractor reads, stay as they were, and no run is spent on them. A host whose extractors do not change never walks a scope again, and one with no extractors never starts the job. On Cloudflare the start rides the backfill's existing per-drive request, so the drive makes no extra request to the scope.
  Kernel: `ATTACHMENT_TEXT_RECHECK_JOB`, `attachmentExtractorSetKey`, `startAttachmentTextRecheck`, `readAttachmentTextRecheckPage`, `requeueUnsupportedAttachmentText` (re-queues a row only while it is still `unsupported` and no extraction run for it is live, so a removed attachment stays removed, a replayed page queues nothing twice, and no run ends over a `pending` row), `attachmentTextRecheckJob`, and a third entry in `KernelJobHandlers`. Both adapters supply it. The `attachmentTextContractSuite` fixture gains `recordUnsupported(tenantId, scopeId, attachmentIds)`.

### Patch Changes

- Updated dependencies [9290962]
  - @substrat-run/kernel@0.219.0

## 0.218.0

### Minor Changes

- 0c989be: The delivery broker's dead letter can be seen and acted on (#3474). A team's owner or admin finds an app's undelivered messages under Data › Dead letter, with each message's content and the receiver's error, and can resend or discard each one. Platform staff see the same entries on the console's scope page, without content. The control plane decides who sees content: only the tenant's own credential gets it, and a staff read never does. A resend or discard writes an admin-log row (`resendBrokerDeadLetter`, `discardBrokerDeadLetter`), and a read writes an access row. vertical-host serves the doors at `/internal/broker/dead-letters` (plus `/resend` and `/discard`) when a deployment passes a `deliveryBroker`. A deployment without one answers 404. A new dashboard key, `dashboard:manage-dead-letters`, is held by owners and admins.
- dd02b09: The delivery broker records the trace a message was committed under and counts exactly what it does (#3474). Each message keeps the invocation that wrote it, plus the W3C trace id of the request whose commit handed it off. A backlog row from an earlier commit is never stamped with a later trace. Receipt, delivery, retry and dead-letter points now carry that trace, and the dead-letter view shows it. The broker also keeps exact per-day counts: received, delivered, retried, dead, resent, discarded and expired, per scope, channel and receiver. Each count is written in the same transaction as the decision it counts. With a `SUBSTRAT_BROKER_LAKE` Pipelines binding, the broker ships the counts to the lake at most every five minutes from its alarm. A day is kept for 62 days once shipped, and for 400 days at most. `counts()` reads them, and `BrokerLakeSink` is the seam. Nothing binds the stream yet. This adds broker schema step 5: two message columns and a counts table.
- da60535: The delivery broker in shadow beside the drain, and a switch that makes it the real path for a tenant (K-74, A5, #3471). Both switches are per tenant and off by default.
  A scope hands off only while the control plane tells it, on its wake's answer, that its tenant is in shadow or live; going on starts after what the scope already holds. In shadow the broker delivers every message to a recorder that keeps ids, types and times, never a body, and nothing else runs. Live, intents are also owed to a receiver that asks the platform's drain to run them; events keep their existing path. Which receivers a message is owed is fixed by the mode it was handed off under, so switching either way with messages in flight loses none and runs none twice.
  Kernel: `ShadowRecorder`, `compareDeliveries`, `liveIntentReceiver`, `receiversFor`, `witnessQueries`, `DELIVERY_HANDOFF_ENV`; `DeliveryBroker.handOff` takes the mode and the comparison window's start; step 5 of `BROKER_SCHEMA`.
  adapter-cloudflare: `definePlatformDeliveryBrokerDO`, registered by `defineScopeDO` for the class the platform supplies; `applyDeliveryMode`, `deliveryWitness` and `intentDeliveryState` on the scope; `SUBSTRAT_DELIVERY_HANDOFF=always` keeps the earlier behaviour for a script with no control plane. adapter-sqlite: `deliveryHandoff`, `applyDeliveryMode`, and the shadow options on `InProcessDeliveryBroker`.
  control-plane-api: the uploader supplies `SubstratDeliveryBrokerDO`, bound as `SUBSTRAT_DELIVERY_BROKER`, to a version whose kernel registers a broker, decided at push and recorded as `platformBroker`; `GET /delivery-broker/comparison` reads a tenant's comparison for staff. vertical-host answers it at `/internal/delivery-comparison`.
  The control plane reads `DELIVERY_BROKER_SHADOW` and `DELIVERY_BROKER_LIVE`. `brokerShadowContractSuite`, run by both adapters.
- facde08: A directory restore reads its copy a page at a time (#3494). Today's copies are hundreds of megabytes, more than an isolate holds and far more than the 32 MiB one RPC carries, so `POST /directory/restore` could not restore any of them. The R2 store hands out a copy's pages (`pages`), and `HostAdmin.restoreDirectoryPaged` restores from them. The Durable Object host stages each piece in the directory (`stageRestorePage`) and then replaces the directory from the stage in one transaction (`commitStagedRestoreAndAudit`), with the same refusals, epoch and audit row as before. A restore that fails part-way leaves the directory as it was. `loadDirectoryDump` takes rows from any source that knows its length (`DirectoryDumpRows`), and the restore contract suite checks a paged restore against a whole one.

### Patch Changes

- 33d7f4e: The directory lake gets a projection of each admin- and access-log row: ids, statuses and counts are kept, and typed text, names and outside identifiers are left out (#3481).
  The access log's methods are a closed list, `ACCESS_LOG_METHODS`, and both hosts record only those.
  The admin log is no longer pruned to its window, and the directory answers its history even when lake reads are on.
- 80a2aa4: Every table walk leaves out the tables a runtime keeps for itself: `_cf_*` and now `_litestream_*`, which celld adds to every Durable Object and Litestream to a replicated SQLite file (#3499). They are not listed, counted, dumped, loaded, dropped or measured by the data-loss fence. A migration or `ctx.sql` statement creating a table under either prefix is refused. contracts exports `isRuntimeTable` and `RUNTIME_TABLE_PREFIXES`.
- 84d5a55: The platform-intent drain's check mode holds only the intents a scope's own wake has asked about since they were requested, and never holds in a scope that already holds half of the pending cap. Holding can then only delay an intent, never cause an operation to be refused. The kick coalescer's cleanup deletes only its own state.
- Updated dependencies [0c989be]
- Updated dependencies [dd02b09]
- Updated dependencies [2f73fad]
- Updated dependencies [da60535]
- Updated dependencies [33d7f4e]
- Updated dependencies [facde08]
- Updated dependencies [80a2aa4]
- Updated dependencies [ac1eb7b]
  - @substrat-run/contracts@0.216.0
  - @substrat-run/kernel@0.218.0

## 0.217.0

### Minor Changes

- d818f4b: Subject erasure reaches the delivery broker's stored messages (#3484): a scope's erasure redacts every copy its broker holds, a late handoff of an erased subject is stored redacted, and a broker that cannot erase refuses the erasure before the key.
- c1f350b: The delivery broker reports what it does (#3474): a data point at each handoff, receipt, delivery and retry, carrying no message content, and its queue depth, oldest message's age, paused receivers and dead-letter count whenever they change. `BrokerTelemetry` is the shared reporter; the Durable Object broker writes to an Analytics Engine dataset bound as `SUBSTRAT_BROKER_TELEMETRY` and answers `state()`, the pure host takes a `telemetry` sink, and `deliveryBrokerTelemetryContractSuite` holds both. Nothing is written unless the dataset or sink is given.
- 7e7e5af: The delivery broker's contract (K-74): `DeliveryBroker`, `DeliveryReceiver` and the shared `BrokerStore`, plus the handoff of a scope's emitted events and raised intents after commit.
  An in-process `InProcessDeliveryBroker` and the `deliveryBroker` host option on the pure host, with `retryHandoffs`.
  `defineDeliveryBrokerDO`, and a scope that hands off to it when its script binds `SUBSTRAT_DELIVERY_BROKER`, retrying from its alarm; nothing is handed off without the binding.
  `deliveryBrokerContractSuite`, run by both adapters.
- 66c2875: The delivery broker's retries become policy (K-74, A4): a delivery per (message, receiver), each subscription's attempts and growing backoff with jitter, a pause per receiver that probes once and resumes on success, `429` and `Retry-After` as slow-down, ordering per (receiver, key), and a dead letter kept 14 days that can be resent or discarded.
  `BrokerStore` takes `subscriptions` and `timing` (over `BROKER_TIMING`) in place of `delivers` and `retryMs`, and its tables are ordered, append-only steps (`broker_schema`). A receiver throws `DeliveryFailure` to say how a delivery failed.
  `InProcessDeliveryBroker` and `defineDeliveryBrokerDO` take `subscriptions`, `policy` and `timing`, and expose `deadLetters`, `resend` and `discard`.
  `deliveryPolicyContractSuite`, run by both adapters.
- c4253aa: Broker to broker and request-reply (K-74, A3): a delivery broker given a `relay` hands each event it holds to every subscribing app's broker through the router, once per app, and takes theirs; each hop drops a repeat by message id. An event crosses only as the producer's own export read releases it (`exportOneVia`), and an app with no broker yet is a settled hop, not a retry.
  A request records who waits for it and until when; its reply is paired once and handed to a resume target, and a reply at or after the deadline is refused and logged. `BrokerRelay`, `RELAY_SUBSCRIPTION`, `BROKER_WAIT_MAX_MS`; the relay's tables are step 4 of `BROKER_SCHEMA`, and a subject's erasure in the broker reaches the requests, replies and failure texts it keeps there, and screens what arrives after.
  Contracts: `relayMessage`, `relayHandoff`, `relayEnvelope` (K-66's caller lines), `relayAnswer` and `BROKER_RELAY_PATH`, which the router may sign.
  `InProcessDeliveryBroker` and `defineDeliveryBrokerDO` take `relay` and expose `acceptRelayed`, `request`, `reply`, `waitOf` and `relayHops`. vertical-host's `/internal/broker-relay` door takes a `deliveryBroker` dep, and answers 404 without one.
  `brokerRelayContractSuite` and `createRelayTestNetwork`, run by both adapters. The platform entry is re-emitted for the new router-signed path.
- ad88c1a: A job's pass now has `attachments()`, the module's system file surface (`open` and `remove`) for the run's scope, beside `scope()`. A deployed vertical can run retention from a job without a harness of its own. On the hosted adapter both share the pass's system door, so a held module defers the pass instead of spending its retries. A scope sweeper's `startJobs` hook can call the new optional `host.startJobRun`.
- d923f9b: The lake drain can seal each event's personal data under its subject's own key, so an erasure reaches the lake copy (#3464, K-37 limit 6). `drainScopeEvents` takes `sealEventPayloads`. With it set, every classified payload is sealed through `sealSubjectPayloads` in one call per batch, and ships in the backup cell's `{"__sealed": …}` shape, which contracts now publishes as `lakeSealedPayload`. A tombstoned subject's payload ships as `null`, and a seal that fails ships and stamps nothing. The control plane turns it on with `LAKE_PAYLOAD_SEAL=on`, which is off by default, for the pass and a scope's kicked drain alike. `createSubjectKeys` reads a batch's keys in one call (`SubjectKeyRecords.readMany`, which both adapters fill). It also re-reads after minting, so a sealer that loses the insert to another sealer uses the stored key, and one that loses to a shred refuses.
- 0516ad7: Workers observability volume is measured per app and installation (#3358): with `OBSERVABILITY_VOLUME_ROLLUP=on`, the daily cost rollup reads each day's log lines and spans per script from the telemetry query (`createObservabilityVolumeReader`), with the tenant and scope a stamped line names and the stored size in bytes, and records them as `log_events`, `log_bytes`, `span_events` and `span_bytes`. A line naming a scope the directory holds and that scope's own tenant is attributed to that installation (`line`); the rest goes to the app's owner. Measured, not billed yet.
- 5db4c15: Workers trace rates are a per-app setting (#3358): `HostAdmin.setVerticalTraceSampling` stores an app's rate for its serving script and for its preview scripts (`traceSampling`, `previewTraceSampling` on the registry row), its owner sets them from the dashboard's Settings → Tracing, and each upload declares the higher of the app's rate and the environment's default (`effectiveTraceSampling`; `VERTICAL_PREVIEW_TRACE_SAMPLING` joins `VERTICAL_TRACE_SAMPLING`). The egress report asks about the serving script too, and lists the scripts that recorded no span (`unobserved`, `spansRecorded`), so an untraced app reads as not observed rather than clean.
- 5f58671: A store-driver approval names the release's foundation version beside its schema (#3175). This is for a driver that rewrites its level-0 foundation in place when it wakes a store. `substrat store-driver approve` takes `--foundation <n>`, the approval records it and keeps it fixed for those bytes, and the approval result and `store-driver status` show it beside the current good release's. `substrat.selfcheck` may answer `foundation`, and the canary refuses a release whose reported foundation differs from the approved one. A rollout, rollback, return or script build that would lower the foundation a script runs is refused, as it is for the schema. A driver with no foundation leaves the field out.
- cc4a402: `getSystemAttachments` now has `remove`, so a module's system principal can delete a file whose retention period has ended. The remove is checked against the target's write key, or its new optional `removePermission` (which admits a remove but not an upload), and its `attachment.removed` event names the module. `systemAttachmentRemoveContractSuite` holds both adapters to it.
- 7dcef43: Speech-to-text calls are metered (#3321): `createModelHost(...).transcribe` runs a transcription on the Workers AI binding through AI Gateway and records one `ModelUsageLine` counting the audio bytes sent (`unit: 'audio-byte'`, `quantity`), priced from the new unit rate card at a stated bytes-per-second basis. The line and the model-usage ledger carry `unit` and `quantity`, NULL on token lines.

### Patch Changes

- 3cf8407: A scope that asks for its provision reconcile after a promote now arms its own wake, so the reconcile lands within seconds even when the requests that woke it committed nothing, instead of waiting for the next scheduled pass (#3435).
- Updated dependencies [d818f4b]
- Updated dependencies [c1f350b]
- Updated dependencies [7e7e5af]
- Updated dependencies [66c2875]
- Updated dependencies [c4253aa]
- Updated dependencies [ad88c1a]
- Updated dependencies [d923f9b]
- Updated dependencies [0516ad7]
- Updated dependencies [5db4c15]
- Updated dependencies [1c3b47f]
- Updated dependencies [5f58671]
- Updated dependencies [cc4a402]
- Updated dependencies [7dcef43]
  - @substrat-run/kernel@0.217.0
  - @substrat-run/contracts@0.215.0

## 0.216.0

### Minor Changes

- 40c58f5: A connection's connector sweep can now run from that connection's own alarm instead of the scheduled pass (K-69, step 4.2 of the tenant-scale RFC). `defineConnectionSweepDO` is one object per connection that holds only its address and its alarm: each run sweeps the one connection and arms the next at its provider's interval, or at the time a crash back-off or poll interval ends. A revoked connection clears its object. The control plane's `CONNECTOR_SWEEP_OWNER` (`connection`, unset by default) hands the sweep to these objects. The pass then only checks that each live connection's object is armed (logged as `connector-wake-check`) and sweeps a connection itself only when its object cannot be reached. Attempt rows, crash back-off, per-connection budgets, landings and the operator's pause are unchanged. `runConnectorSweep` takes `connections`, to sweep only those, and `onNextAttempt`, which reports when a connection the sweep waited out is worth trying again.
- ccb4f66: K-68 (directory split), step 3b part 2: the dual-write also copies the registry's claims — a tenant's id and slug on create, a hostname on bind, released on delete, the slug freed and the id tombstoned on reap — through the intent-first crossing, recorded in the tenant's object beside the row that makes them. Still off unless `DIRECTORY_MIRROR` is set.
- f2b4111: K-68 (directory split), step 3b: the directory can dual-write every row to the object it is placed in after the split — its tenant's directory object or the registry — from an outbox the directory's own triggers fill, applied once per key and never backwards. Off unless `DIRECTORY_MIRROR` is set; nothing reads the objects yet.
- 44ba8aa: Peer-call answers can be read from the routing read model: the directory publishes an answer that dispatches once a router asks for it, and the router reads it memory → KV → the directory under its own `PEER_READ_MODEL` switch, off by default.

### Patch Changes

- d23b8c9: The control plane's daily directory copy succeeds again. A copy that outgrew one scheduled pass was cut off and left its snapshot behind, and every later attempt then failed while dropping it and resetting the directory. The leftover is now dropped in its own steps, a copy longer than its budget pauses and the next pass resumes it, and a failed or cut-off copy is recorded as an ops failure. `DirectoryBackupStore.lastAttempt` now returns the attempt record, which can carry a paused copy.
- c8e820f: A directory copy cut off part-way no longer makes every later copy fail and reset the control plane's directory. The snapshot it left behind was dropped inside the next copy's own transaction, which doubled that transaction until it failed. It is now dropped in separate steps before the next snapshot is taken.
- Updated dependencies [40c58f5]
- Updated dependencies [84ad789]
  - @substrat-run/kernel@0.216.0

## 0.215.0

### Minor Changes

- 291c401: The platform's own bookkeeping reads during a scheduled pass are recorded as one access-log row per pass instead of one per read (K-73, amends K-24; #3326), and the directory's access log now ships to the lake by default alongside the admin log.
- 27b025e: A hosted scope with work for the platform now wakes itself (K-69, step 4 of the tenant-scale RFC). After a commit that enqueues a platform intent or leaves an event unshipped, the scope arms its alarm and asks the control plane for its own drain, within seconds for an intent and within five minutes for the lake. While the work stays, it looks again on a back-off capped at 15 minutes. A scope with nothing pending arms nothing, so an idle scope costs no request. The control plane's `SCOPE_WAKE_PHASES` (`platform-requests`, `events`, unset by default) hands each phase to the scopes: the per-scope drain object then ships the scope's events to the lake too, and the scheduled pass only checks, leaving work younger than an hour to its scope and draining older work as before. Each check is logged as `scope-wake-check`. A kick to a `defineKickCoalescerDO` object may name what it wants, and its pass is handed the union (`KickWants`); a pass's `more` may name the part that had more. The scope's drain object uses it so a lake-only drain runs no intents. The kernel exports `drainScopeEvents`, the pass's event drain takes `eventDrainCheck`, and the intent drain takes `holdFrom` and reports `leftToScope`.

### Patch Changes

- 3e5e4f1: A control-plane directory whose `_substrat_sweep_runs` table predates its `request_id` column starts again. The table's dedupe index was created before the column was added, so every start failed with "no such column: request_id" and the column never arrived. The index is now created once the columns exist.
- Updated dependencies [291c401]
- Updated dependencies [27b025e]
  - @substrat-run/kernel@0.215.0

## 0.214.0

### Minor Changes

- d419e56: After a promote, a scope now asks for its provision reconcile on its next wake instead of waiting for the batched pass (K-69, step 5 of the tenant-scale RFC). The first time a scope object runs its migration pass on a version it has not asked about, it writes one `provision-reconcile` intent into its own journal, once per version, never from a copy, never after a failed migration, and never into a full journal. The response that woke it flags a drain, and the control plane reconciles the scope against the version it runs if the directory says it is behind, with the batched pass's own rule, reach and receipt. `PROVISION_RECONCILE_ON_WAKE=off` turns the handler into a no-op, and the batched pass (`PROVISION_RECONCILE_BATCH`) stays on beside it for now. Staff read how far a vertical's installs have come at `GET /verticals/:slug/reconcile-progress`, idle installs included, and the console shows it on the vertical's page. Contracts adds `PROVISION_RECONCILE_KIND`, `provisionReconcilePayload`, `provisionReconcileResult` and `reconcileProgressReading`. The kernel adds `provisionReconcileTarget` and `reconcileProgressOf`, and refuses `provision-reconcile` from module code. The control-plane API adds `provisionReconcileHandler`, `reconcileOnWakeEnabled`, `readReconcileProgress` and the staff client's `readReconcileProgress`.
- 6b08a73: The routing read model (#3395, K-72 proposed). With a `ROUTES` KV namespace bound, the control plane's directory publishes every route and every vertical's serving policy to it, captured by triggers in the same transaction as each change, reconciled by the scheduled pass and re-published after a restore. `createReadModelRouteResolver` reads memory → KV → the directory, and the router's `ROUTE_READ_MODEL` (`off` by default, `compare`, `on`) decides whether it does. Residency-pinned routes are never published (K-36).

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/kernel@0.214.0

## 0.213.0

### Minor Changes

- b6ac54e: The directory can prune a captured data set to its 35-day window once the lake provably holds the rows (K-70), behind a switch that is off by default and only for data sets whose history is read from the lake.
- 86b1995: K-68 (directory split), step 3a: the directory registry and per-tenant directory object classes, created empty beside the existing directory, with the intent-first crossing helper (`runCrossing`), its one-database seam (`SqliteScopeHost.directoryObjects()`) and the crossing contract suite. Nothing routes traffic to them yet.

### Patch Changes

- 3b46226: The directory split inventory lists the window prune (`pruneDirectoryLakeWindow`) among the callers each directory object runs.
- Updated dependencies [b6ac54e]
- Updated dependencies [86b1995]
  - @substrat-run/contracts@0.213.0
  - @substrat-run/kernel@0.213.0

## 0.212.0

### Minor Changes

- 7506838: The directory gets an outbox to the lake for its own logs and meters (K-70): capture per data set, off by default, written in the same transaction as each row, drained by the scheduled pass, and a dry-run-first backfill of the rows it already holds.

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/kernel@0.212.0
  - @substrat-run/contracts@0.212.0

## 0.211.0

### Minor Changes

- 48f81c6: A hosted vertical's connector deliveries now go out within seconds of the commit, and a large backlog drains instead of being dead-lettered (#3365). Routed connector deliveries have a room of their own (`MAX_PENDING_CONNECTOR_DISPATCHES`), so module intents and sweep reports no longer take their slots. A delivery that finds the room full is no longer counted as an attempt. It stays due, and the scope asks for a drain. The control plane runs a kicked drain in a per-scope object (`PlatformDrainKickDO`) rather than the router's `waitUntil`. The drain re-lists and refills until the backlog is gone, and runs again while more remains. The scope's sweeper pass and a connection being connected or rotated each ask for a drain. Staff can re-drive a failed connector intent or a dead-lettered executor delivery with `POST /tenants/:t/scopes/:s/redrive`, audited as `redriveDelivery`.
- f2df1c8: The daily directory copy can read its append-only and log tables by reference instead of copying them into a snapshot first (`DIRECTORY_BACKUP_BY_REFERENCE`: `off` by default, `verify`, `on`), and every copy now records the directory's point-in-time-recovery bookmark.
- d909214: A daily stale-scopes report finds the scopes nothing will clean up. Once a UTC day the platform sweep lists, from the directory alone: live scopes whose tenant is not active or whose vertical is gone, active primary scopes no hostname or peer binding reaches, scopes stuck provisioning, forks and previews with no expiry or past an expiry the GC has not reaped, and archived scopes with no archive date. It also lists active primary scopes with no routed request in 30 days, judged from the daily request rollup and only once the rollup covers the window. Each finding keeps when it was first and last seen. Staff read them at `GET /stale-scopes`, and the console lists them on the Scopes page. The report moves nothing. Contracts adds `staleScope`, `staleScopeTake`, `staleScopesReading` and `staleScopeFindingKind`. The kernel adds the `staleScopes` sweep option and the optional `HostAdmin.recordStaleScopes`, `listStaleScopes` and `listStaleScopeTakes`, which both adapters implement.
- e50545c: A W3C trace id now follows a request across every app it touches. The router continues the incoming `traceparent` when it is well formed, and starts a new trace when there is none or it is malformed. It puts the trace on the request it dispatches and names its id as `traceId` on its own request line. The trace goes on to every call the platform makes for that request: peer calls, store calls and connector calls. Each hop continues it under a new span. The invocation line has an optional `traceId`, so one request can be followed across apps, and a `ctx.log` line joins it through its `invocationId`. A trace id is a correlation id only and grants nothing. A caller's `tracestate` reaches the routed app only beside the trace it belongs to. No platform hop after that carries one, and a call to a third party gets no trace header from the platform. Contracts adds `TRACEPARENT_HEADER`, `TRACESTATE_HEADER`, `parseTraceparent`, `traceIdOf` and `nextTraceparent`. The kernel adds `currentTraceparent`.

### Patch Changes

- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0
  - @substrat-run/kernel@0.211.0

## 0.210.0

### Minor Changes

- 9287e1d: kernel: `ScopeStub.heldPermissions()` reads the keys a person could pass a check for in a scope (held at the scope or on one record), capped by the stub's delegation; `heldKeysOf` builds it from a checker's holdings.
  adapter-sqlite: a person's stub answers `heldPermissions()`.
  adapter-cloudflare: a person's stub answers `heldPermissions()`, read inside the scope's Durable Object.
  contract-tests: the delegation-ceiling suite holds `heldPermissions()` to the same ceiling as a check.
  vertical-host: the MCP endpoint's `tools/list` shows only the tools the caller could call; a call to an unlisted tool is still answered by its own check.

### Patch Changes

- Updated dependencies [5c87d2a]
- Updated dependencies [9287e1d]
  - @substrat-run/contracts@0.210.0
  - @substrat-run/kernel@0.210.0

## 0.209.0

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/kernel@0.209.0

## 0.208.0

### Minor Changes

- 188d7a2: Platform usage, priced (#3316): the Billing page shows per day what a team's apps used of the platform and what it would cost at the platform's price, by app and live or preview, marked not charged. The console shows staff each tenant's cost, markup and price per day, with its costliest verticals, its preview share and the unattributed residual.

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0
  - @substrat-run/kernel@0.208.0

## 0.207.0

### Minor Changes

- 98e8423: Preview forks can copy less than all of prod (#3232). `substrat preview create --sample <n>` copies the newest n rows of each table, among those whose parents it copied, and the events, attachments, grants and links about them. `--max-rows <n>` counts the rows a fork would copy before it starts and refuses it above n, with the count and the largest tables; `--sample-over-cap <n>` copies that sample instead. The generated deploy workflow passes them from the `SUBSTRAT_PREVIEW_SAMPLE`, `SUBSTRAT_PREVIEW_MAX_ROWS` and `SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP` repository variables; unset, a preview copies prod whole as before.

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/kernel@0.207.0

## 0.206.0

### Minor Changes

- 5244ed9: The platform keeps what Cloudflare bills it for, per tenant, vertical and scope: a daily cost rollup reads each closed day of Workers CPU, Durable Object requests, rows read and written, storage write units and duration from Cloudflare's analytics, with the 95% confidence interval where a dataset is sampled, and attributes each row through the directory (a Durable Object to the scope whose object id the directory recorded, a script to its vertical, version and owner on that day). Quantities only, no price. Each scope's object id is learned from the script that holds its data (`/internal/scope-object-id`), and staff read the rollup at `GET /meters/cloudflare-costs` and load an older snapshot day at `POST /meters/cloudflare-costs/days`.
- 03d8f69: The markup schedule (#3316): what a tenant is charged over cost is now data in the control plane, a default plus dated overrides per tenant, billed dimension and kind, set by staff and recorded in the admin log. Prices are computed at read with the decimal helpers; the model ledger and the builder studio price model calls from it, at today's 30%.
- a23e0a1: The snapshot taken before an update now expires after 30 days, and the scheduled sweep deletes it, so these copies no longer pile up. Platform staff can move or pin a copy's expiry with `PUT /tenants/:t/scopes/:s/expires-at`.
- a6146fc: A hosted scope object counts the SQLite rows each invocation writes and reads, by origin (the vertical's own operation, or a platform verb such as a preview fork's load, a migration pass, a drain or a sweep), into an Analytics Engine dataset the uploader binds, so platform work inside a tenant's scope can be told apart from the vertical's.

### Patch Changes

- Updated dependencies [ec6c0ee]
- Updated dependencies [5244ed9]
- Updated dependencies [ff7fc65]
- Updated dependencies [03d8f69]
- Updated dependencies [866be58]
- Updated dependencies [a23e0a1]
- Updated dependencies [a6146fc]
  - @substrat-run/kernel@0.206.0
  - @substrat-run/contracts@0.206.0

## 0.205.0

### Minor Changes

- b83cf97: Subject access (D-74), the door: `POST /tenants/:t/scopes/:s/subjects/:id/access` returns one person's package (their events and records, other people masked, recipients marked not available) with an HTML page, and records a `subjectAccess` admin row holding counts and the request's reference. A team's owner or admin runs it from a new Personal data section of the app's Data tab, behind `dashboard:subject-access`, and Audit shows it under their name.
- 95a6184: Subject access (D-74), the read: `HostAdmin.readSubject` pages what a scope holds about one data subject, every event keyed to them and the rows of each declared entity, matched by the predicate erasure uses. A partial `subject_id` index serves it and erasure, and `subjectAccessContractSuite` holds the read to the shred's counts on every adapter.

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/kernel@0.205.0

## 0.204.0

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0
  - @substrat-run/kernel@0.204.0

## 0.203.0

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/kernel@0.203.0

## 0.202.0

### Minor Changes

- b59a4af: Code reviews are shown priced at zero beside what they would cost. The model-usage summary takes the scopes whose lines are zero-rated, and each row and the totals carry `zeroRatedCalls` and `zeroRatedUsd`, left out of `billedUsd`. A team's usage gains a `reviews` block (tokens, would-be cost, charged), which the dashboard's Billing page shows as "free in preview". The console's model-usage table shows the zero-rated amount.

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/kernel@0.202.0

## 0.201.0

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0
  - @substrat-run/kernel@0.201.0

## 0.200.0

### Minor Changes

- d62a936: `HostAdmin.putConnectorStateFenced(id, { key, expected }, writes)` writes a batch of connector-state rows only if one other row, the fence, still holds `expected`. The fence check and the writes run in one transaction on both scope hosts. A vertical connector's answer under a scope's state lease is now written fenced on that lease. A call that took the lease over can no longer have its writes interleaved with an earlier call's.

### Patch Changes

- 20cdb03: A connector's call into an app (`/internal/connector-invoke`) now writes one invocation line, of the new kind `connector`, so the app's Logs list each record a connector landed or failed to land (#3235). The line carries ids, the operation, `connection` as who it ran as, the outcome, the kernel's problem code and what the operation emitted, by count and type; never the provider's input or the error's text. adapter-cloudflare writes it from `connectorInvokeLocal`, so an app writes it once it is built against this release. control-plane-api: `connector` is a value of the `kind` facet. dashboard: the Logs page names it "connector call".
- Updated dependencies [53679f8]
- Updated dependencies [5f0276e]
- Updated dependencies [d08db0d]
- Updated dependencies [2c4a11d]
- Updated dependencies [20cdb03]
- Updated dependencies [d62a936]
- Updated dependencies [eb34bb2]
- Updated dependencies [f648aa8]
  - @substrat-run/contracts@0.200.0
  - @substrat-run/kernel@0.200.0

## 0.199.0

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0
  - @substrat-run/kernel@0.199.0

## 0.198.0

### Minor Changes

- a7d4147: A call made for a person through another app (`getScope(…, { delegation })`) now records which app acted: every event it emits and every denial it writes carry `delegation: { actor }`, in a new nullable `delegation` column on `_substrat_outbox` and `_substrat_denials` that existing scopes gain on their next wake (#3176). `readHistory`, `readScopeHistory` and the denial reads return it, with `null` meaning nobody acted for anyone; a consumer's or a schedule's emit never carries it. The event envelope carries it as an optional `delegation`, and the lake stream schema declares the column.
- f57381d: `getScope` takes `delegation: { actor, scope }` for a person acting through another app: the delegated scope caps every permission decision the call makes and keys its own idempotency recordings, on both adapters, with a contract suite holding them to it (#3161). With `via`, the call arrived through that peer and also passes its admission, on every invoke: declared in `peers` and switched on, so `revokeFromPeer` stops it too.

### Patch Changes

- db1b0df: An operation refused for a missing entitlement no longer tells the caller every entitlement key the tenant holds (#3105). The refusal is still `not_found`, and its `detail` is now `operation not entitled: <operation> — tenant does not hold '<key>'`, with no `; holds: …` list. The required-vs-held diagnosis (#691), expired keys marked, moves to a server-side `entitlement-denied` warn line keyed by the request id (`x-substrat-request-id`), written by all three gates: the Cloudflare coordinator, the scope Durable Object and the SQLite adapter. `entitlementDenial(operation, requiredKey)` drops its third argument; `refuseEntitlement` and `entitlementDenialLine` are new.
- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [f57381d]
- Updated dependencies [db1b0df]
- Updated dependencies [70d8dc5]
- Updated dependencies [f57381d]
- Updated dependencies [e52951e]
  - @substrat-run/contracts@0.198.0
  - @substrat-run/kernel@0.198.0

## 0.197.1

### Patch Changes

- Updated dependencies [f3c4166]
  - @substrat-run/contracts@0.197.1
  - @substrat-run/kernel@0.197.1

## 0.197.0

### Minor Changes

- 7b93798: kernel: `ScopeAttachments.openStream(id, { range })` reads one byte range, and a blob store may read it as a slice (`getRangeStream`).
  adapter-sqlite: the file store reads a byte range as a slice.
  adapter-cloudflare: R2 reads a byte range as a slice.
  vertical-host: `door.attachments(c)` is the signed-in person's files; `workerDoor({ attachments: true })` serves and removes a file at `/api/attachments/:attachmentId`, streamed and seekable; `serveAttachment` answers a file request the same way, and the link-share download now streams and answers ranges.
  create-substrat: a generated app serves its files through the door.
- 2fd76c2: contracts: download links, the read-side counterpart of upload links: the mint input, the path, and two kernel-authored events (`attachment.download-link-minted`, `attachment.download-link-revoked`).
  kernel: `ctx.attachments.mintDownloadUrl` and `revokeDownloadLink`; `ScopeHost.openDownloadLink` reads one file as the principal who minted the link, re-checking their read key on every read.
  adapter-sqlite: download links, in a new `_substrat_download_links` spine table that a copy leaves behind.
  adapter-cloudflare: download links, in a new `_substrat_download_links` spine table that a copy leaves behind.
  contract-tests: `downloadLinkContractSuite`, which both adapters run.
  vertical-host: `mountDownloadLinkRedeem` serves a download link's file, streamed and seekable, and `workerDoor({ attachments: true })` mounts it; the invocation log redacts its secret.
  control-plane-api: the platform entry re-emitted, so a pushed vertical's invocation log redacts a download link's secret.
  create-substrat: the template's comment names download links.

### Patch Changes

- Updated dependencies [7b93798]
- Updated dependencies [2fd76c2]
  - @substrat-run/kernel@0.197.0
  - @substrat-run/contracts@0.197.0

## 0.196.0

### Patch Changes

- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0
  - @substrat-run/kernel@0.196.0

## 0.195.0

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0
  - @substrat-run/kernel@0.195.0

## 0.194.0

### Minor Changes

- 0dab770: A deployed vertical can hold its sample world in a seeded preview (#3108). `workerDoor({ world })` serves `/internal/seed-world` and `/internal/personas`, which seat the world's personas only in a clean-room preview; `seatWorldWith` and `personaPrincipal` seat them through the vertical's own identity directory, as the same principal on every push. A persona marked `invited` is offered but never seated. The template's sample world moves to `src/world.ts`.

### Patch Changes

- a86a5e7: The lifecycle heal backs off from a scope whose delivery keeps failing, and files one ops-failure row per error instead of one every pass (#3119).
- Updated dependencies [7d95a78]
- Updated dependencies [0dab770]
  - @substrat-run/kernel@0.194.0
  - @substrat-run/contracts@0.194.0

## 0.193.0

### Patch Changes

- 15e97c6: The router kick drains the scope a platform intent went into, not only the routed one: `onPlatformRequests` reports the scope, `kickFlags` writes it into `x-substrat-platform-request`, and the control plane honours it within the routed scope's tenant and vertical. A vertical-defined connector's binding can be polled on request (`verticalConnectorScopeSync`), so its connect-time sync and "sync now" run instead of answering 501.
- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0
  - @substrat-run/kernel@0.193.0

## 0.192.0

### Patch Changes

- Updated dependencies [d272d9b]
  - @substrat-run/kernel@0.192.0
  - @substrat-run/contracts@0.192.0

## 0.191.0

### Minor Changes

- 5464d57: `HostAdmin.swapConnectorState` writes a connector's state row only if it still holds the value read, so two writers that raced on one row cannot both win.
- ca94c35: An invited person is let in by the address their sign-in provider verified, with no link to click: the worker door finds the open member invite naming that address and binds them to it (`admitByAddress`, both hosts' `exchangeBecomeLinkById`). `workerDoor({ invites })` mounts `POST /api/member-invites` and its withdrawal, which run the vertical's own operation as the caller. A member invite's link now expires after 14 days, and one naming an address is accepted only from a verified holder of that address.

### Patch Changes

- 86e51bd: Member invites: `exchangeBecomeLinkById` exchanges only a link carrying the label it is given, and the door passes the member invite's. An address has one open invite per scope (a second is 409), a withdrawal asks who may withdraw before it takes anything, accepting a link answers someone already in with their principal, and the door asks the directory again only after a contested exchange.
- Updated dependencies [5464d57]
- Updated dependencies [ca94c35]
- Updated dependencies [86e51bd]
  - @substrat-run/kernel@0.191.0
  - @substrat-run/contracts@0.191.0

## 0.190.2

### Patch Changes

- Updated dependencies [e2a6b1f]
  - @substrat-run/contracts@0.190.2
  - @substrat-run/kernel@0.190.2

## 0.190.1

### Patch Changes

- Updated dependencies [c9db03c]
- Updated dependencies [f0dd3fe]
- Updated dependencies [3c0c8e8]
  - @substrat-run/contracts@0.190.1
  - @substrat-run/kernel@0.190.1

## 0.190.0

### Patch Changes

- Updated dependencies [de51bee]
  - @substrat-run/contracts@0.190.0
  - @substrat-run/kernel@0.190.0

## 0.189.0

### Patch Changes

- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/contracts@0.189.0
  - @substrat-run/kernel@0.189.0

## 0.188.0

### Minor Changes

- 8bbd127: `workerDoor` joins a person the first time they reach a scope, through the `join` a worker names, and then gives them every shape its `permissions` declare `bootstrap` with `holder: 'self'`, once, so a revoke stays revoked (`grantSelfShapesLocal`, `grantEntityShapeOnceIn`). A hosted owner could sign in and then not create anything. The template's worker says where a join goes.
- da48705: Deleting a scope now fences its stores. A deletion path sends `substrat.fence`, which the store entry answers in front of any driver: it marks the object, waits for the calls inside it, and hands the driver its `substrat.wipe`. The object then answers 410 `store_fenced` to a vertical's call, whenever it was signed, and refuses the platform's stage and commit, so nothing can recreate a deleted store. The retention sweep takes its copy-move claim before it fences, so a refused reap leaves the stores whole. A vertical reads a fenced store as `not_found`, with `storeCode: store_fenced`. Where a scope's row stays, the directory records the fence first (`markScopeStoresFenced`), and the scope then cannot be unarchived, restored into, backed up, forked or pulled whole, nor its tenant un-deleted. A reap asked again on such a scope takes no new backup. The platform sweep takes `reapTenantScopeFn`, the per-scope reap a tenant reap composes. The control plane uploads store scripts from its own bundled entry, so it deploys first and its walk replaces them; until the walk reaches a script a reap gets 502 and fails closed, after a snapshot or preview reap has unbound its names. No driver release is approved in production yet.

### Patch Changes

- Updated dependencies [8bbd127]
- Updated dependencies [da48705]
  - @substrat-run/kernel@0.188.0
  - @substrat-run/contracts@0.188.0

## 0.187.0

### Minor Changes

- c31c3d6: An operation reads the caller's verified address as `ctx.verifiedEmail` (K-61), passed to `getScope` by the door. A `join` or `sign-up` that takes `email` no longer loads: upgrading such a vertical means reading `ctx.verifiedEmail` instead.

### Patch Changes

- Updated dependencies [c31c3d6]
  - @substrat-run/contracts@0.187.0
  - @substrat-run/kernel@0.187.0

## 0.186.0

### Patch Changes

- Updated dependencies [589ae99]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0
  - @substrat-run/kernel@0.186.0

## 0.185.0

### Minor Changes

- cffd8d7: Meter how long each successful hosted build worked, per tenant and vertical, and report it in a team's metered usage.

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0
  - @substrat-run/kernel@0.185.0

## 0.184.0

### Minor Changes

- 770654c: `ControlPlaneDO.directoryInventory()` counts the rows of every table the directory holds and its tenants by status, with no row values.

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0
  - @substrat-run/kernel@0.184.0

## 0.183.0

### Patch Changes

- c17ba1a: The Data tab loads for a scope whose search index outlived the table it was built over, instead of failing with `no such table`.
- Updated dependencies [6a85238]
- Updated dependencies [c17ba1a]
- Updated dependencies [aa567d3]
  - @substrat-run/kernel@0.183.0
  - @substrat-run/contracts@0.183.0

## 0.182.0

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0
  - @substrat-run/kernel@0.182.0

## 0.181.0

### Minor Changes

- 3cbbe62: A control-plane-less host refuses every door into a scope whose tenant is not recorded (no provision receipt and no role rows) with the same `not_found` a mismatched (tenant, scope) pair gets, instead of admitting it with a `tenant-unrecorded` warn line; the ownerless reconcile now records the platform's tenant on such a scope, as a full reconcile and a lifecycle delivery do.

### Patch Changes

- c797d27: A CP-less host reads its connection grants without asking for a control plane it does not have, so a declared landing on a hosted vertical is granted instead of failing every pass (#2892).
- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0
  - @substrat-run/kernel@0.181.0

## 0.180.0

### Minor Changes

- fd7be61: A member who is already in a scope can now be bound to a record by a `bind` link (K-60), a third capability mode beside `act` and `become`. A holder of the binding's key on the record mints it for one named member with the hosts' new `mintBindLinkBounded`. It binds that member when their own session presents it: `exchangeCapability(…, { mode: 'bind', presenter })`. It is single use, its expiry is optional, and it is on the spine as the new `capability.bind-minted` and the record's unchanged `entity.holder-bound`. An unbind of the record, or the erasure of the member it names, revokes it. `vertical-auth` mounts it with `mountBindLinkRoutes`, and `contract-tests` adds `bindLinkContractSuite`.

### Patch Changes

- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0
  - @substrat-run/kernel@0.180.0

## 0.179.0

### Minor Changes

- f45974b: The access log names the person a read was made for (`onBehalfOf`) when a team credential carried one; rows written before the column read it as null.

### Patch Changes

- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0
  - @substrat-run/kernel@0.179.0

## 0.178.0

### Minor Changes

- 251a62b: A store driver's dump moves in pages (D-69). The reserved operations `substrat.export` and `substrat.import` are removed, and `substrat.export-page`, `substrat.stage-page`, `substrat.commit-stage` and `substrat.discard-stage` take their place. A chain of pages is one moment, told by an opaque `revision`, and the commit is the only step that changes the object. A registration declares `dumpPageMaxBytes`, the largest page its driver takes, at most `STORE_DUMP_PAGE_MAX_BYTES` (3 MiB); one served by a plane that predates it parses, and `servedStoreDriverRegistration` reads a plane's registry dropping keys it does not know. The canary loads the release's fixture (`storeCanaryFixture`, a store dump of at most `STORE_CANARY_FIXTURE_MAX_ROWS` rows) as a stage of several pages through `writeStoreDumpPages` and reads it back through `readStoreDump`. The kernel exports `readStoreDump`, `writeStoreDump`, `writeStoreDumpPages` and `storeDumpPages`; the canary and the runner suite check the new operations, and `counterScopeStoreRunner` is a paged driver.

### Patch Changes

- 5c62ade: The scheduled directory backup reads and stores the directory a page at a time, so a directory larger than its Durable Object's memory is backed up again, and a failed copy is retried after six hours rather than on every sweep. Contracts adds `directoryDumpPage`; `HostAdmin` gains an optional `exportDirectoryPage`; `DirectoryBackupStore` replaces `put` with `begin` (a breaking change for a store implemented outside this repo) and notes attempts. Copies stored whole before this still read.
- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0
  - @substrat-run/kernel@0.178.0

## 0.177.0

### Minor Changes

- 1b2892a: The control plane can read the migrations a pushed bundle registers (#2351): a `defineScopeDO` class exposes them under `REGISTERED_MIGRATIONS`, `loaderMigrationExtractor` evaluates a bundle in a Worker Loader isolate with no bindings and no network, and with the `extractMigrations` option a push whose declared migrations differ, or whose worker entry cannot be evaluated, is refused before upload. A version pushed earlier is read at its first promote. Both directories record the digest of what was read (`versionMigrationsExtracted`), and the promote review says whether its migrations were read from the bundle.
- fafa51e: The event drain now prunes a scope's outbox: a row drained to the lake more than 90 days ago is deleted once every local consumer of its type has taken it, unless its type is exported to another vertical or it is its entity's newest event. History reads cover that window and older history is in the lake; a scope walk resumed below the pruned range refuses with `WatermarkPruned`, so a mirror resyncs. A consumer added later backfills only the retained window. Scopes that never drain are never pruned.

### Patch Changes

- 0afb860: A scope-store `storeCode` starting with `substrat.` is now the platform's alone: a call the platform refuses arrives as `substrat.refused`, one it cannot serve as `substrat.unavailable`, and an answer outside the envelope as `substrat.bad_envelope` (was `bad_envelope`). A store that answers a `substrat.` code itself arrives as `substrat.bad_envelope`, so a store's answer is never mistaken for the platform's. The contracts package adds `PLATFORM_STORE_CODE` and `isPlatformStoreCode`, and the kernel's `callScopeStore` takes `{ send, through: 'platform' }` for a transport whose answer comes back through the platform's hop.
- de5ea61: `storeAnswerOf` judges a scope store's HTTP answer once: an error envelope at any status, a result only on a 2xx. The direct-binding store path now refuses a result on a non-2xx as `bad_envelope`, as the platform hop already did.
- Updated dependencies [8ccf734]
- Updated dependencies [1b2892a]
- Updated dependencies [e3f681a]
- Updated dependencies [90ca456]
- Updated dependencies [90ca456]
- Updated dependencies [3c97959]
- Updated dependencies [fafa51e]
- Updated dependencies [0afb860]
- Updated dependencies [90ca456]
- Updated dependencies [90ca456]
- Updated dependencies [de5ea61]
  - @substrat-run/contracts@0.177.0
  - @substrat-run/kernel@0.177.0

## 0.176.0

### Minor Changes

- ab8f9c2: An operation may declare `impersonation: 'refused'`: an act only the person may make, which both hosts refuse under any impersonation session before its handler runs.
- be155c1: Unbinding a record now revokes its pending binding links in the same transaction, and the unbind answers `revokedLinks`: a link must not outlive the binding it was made for.

### Patch Changes

- 8d5d1a2: A scope dump carries each module table's own indexes and guard triggers, and a restore puts them back, so a module's own invariants come back with a restore; the restore's admin row says what was carried and which triggers were left out.
- Updated dependencies [74b0e7a]
- Updated dependencies [1e8abe0]
- Updated dependencies [3630807]
- Updated dependencies [e1ce6d8]
- Updated dependencies [ab8f9c2]
- Updated dependencies [8d5d1a2]
- Updated dependencies [be155c1]
  - @substrat-run/contracts@0.176.0
  - @substrat-run/kernel@0.176.0

## 0.175.0

### Minor Changes

- ac9be30: A request's invocation line names the lifecycle moves its operation made (`transitions`: entity, from, to). `assertTransition` takes the operation's context as an optional last argument and notes each legal move on it through the new `ctx.noteTransition`. Both scope hosts report the moves after the commit on `onEmitted`, and drop the ones a rolled-back `ctx.atomic` made. The tenant request read projects them. The work order and booking engines pass their context, so their moves are recorded.

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0
  - @substrat-run/kernel@0.175.0

## 0.174.0

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0
  - @substrat-run/kernel@0.174.0

## 0.173.0

### Minor Changes

- 77318c1: Requests carry a line count. `InvokeOptions.onLogLines` reports how many `ctx.log` lines a call wrote under its invocation id, including the consumers its post-commit tail ran inline, and it reports them for a failed call too. Both scope hosts report it. The invocation line carries it as `logLines` (`null` when not recorded), and the tenant request reads return it.

### Patch Changes

- Updated dependencies [77318c1]
  - @substrat-run/kernel@0.173.0
  - @substrat-run/contracts@0.173.0

## 0.172.0

### Patch Changes

- 06c306f: control-plane-api: a scope copy of a busy source catches up on the writes it took while it was read, instead of waiting for a quiet moment
  contracts: a dump page says when it was read under the capture it was asked for (`captured`), and the capture's refusals are named (`CAPTURE_REFUSALS`)
  adapter-cloudflare: a dump page read under a capture says so
- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
  - @substrat-run/contracts@0.172.0
  - @substrat-run/kernel@0.172.0

## 0.171.0

### Minor Changes

- e3f11a8: A paged scope copy can now catch up on the writes its source takes while it is read, so a later release can copy a busy scope without needing a quiet moment. A dump page read with `capture` opens a capture on the source and names each row by its source rowid (`rowids`). `exportDumpChanges` (`/internal/export-changes`, `exportScopeChanges`) hands over what was written since, in batches, and the final batch ends the capture at the write revision the copy is true at. `stageDumpChanges` (`/internal/stage-changes`, `stageScopeChanges`) applies a batch to the destination's stage, and `endDumpCapture` (`/internal/capture/end`, `endScopeCapture`) ends a capture whose copy stopped. A capture nobody asks for within one copy lease ends before the next write. Nothing calls these yet, and copies behave as before.

### Patch Changes

- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0
  - @substrat-run/kernel@0.171.0

## 0.170.0

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0
  - @substrat-run/kernel@0.170.0

## 0.169.0

### Minor Changes

- 9e6412c: `HostAdmin.revokeFromConnection` takes one key back from a live connection on one scope, the inverse of a scope-level `grantToConnection`: the scope's grant tuple goes first, then the directory record is tombstoned so no reconcile delivers it again, and the action is audited only when something changed. Hosted, the tuple is removed through the new `/internal/connector-revoke` route of the deployment serving the scope; a deployment on an older `@substrat-run/vertical-host` cannot take it, and the call refuses with `ConnectorRevokeUnsupported` without changing anything. `ConnectionInspector.unbindScope` drops a connection's binding to one scope.
- 77d504f: A scope can make, bind and unbind its own connection through the connection relay. The upsert takes `owner: 'scope'` for a provider the scope's running version lands `on-request` and whose connector opens a scope's own connection. `relayConnectionBind` and `relayConnectionUnbind` (`/internal/connections/bind` and `/unbind`) bind that connection to that scope alone, with the scope's own options validated by the connector, and take the binding and its key back again. A vertical-defined connector's routed event is handed its scope's own connection when it holds one. The kernel exports `onRequestLandingFor` and `binderOf`, `ConnectionBinder` gains `unbind`, `revokeFromConnection` takes an optional `revokedBy`, and the binding audit an optional `requestedBy`.
- fb2de85: The connection store can hold a connection owned by one scope, keyed apart from the tenant's and every other scope's, so two scopes could each hold their own connection to one account. `Connection.ownerScopeId` names the owner (`null` for a tenant-owned connection), `createConnection` takes it, `listConnections` filters by it, and `openConnection` opens a scope's own connection only when its owner is named. The connector pass never lands a scope-owned connection. Tenant-owned connections behave exactly as before, and the connection relay still makes only tenant-owned ones.

### Patch Changes

- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/contracts@0.169.0
  - @substrat-run/kernel@0.169.0

## 0.168.0

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0
  - @substrat-run/kernel@0.168.0

## 0.167.1

### Patch Changes

- @substrat-run/contracts@0.167.1
- @substrat-run/kernel@0.167.1

## 0.167.0

### Patch Changes

- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0
  - @substrat-run/kernel@0.167.0

## 0.166.0

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0
  - @substrat-run/kernel@0.166.0

## 0.165.0

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0
  - @substrat-run/kernel@0.165.0

## 0.164.0

### Minor Changes

- 0b19237: Promoting a version whose permission or migration digest changed now requires the review binding alongside its acknowledgement. A client that sends a bare acknowledgement receives `precondition_failed` with an instruction to upgrade to CLI 0.45.0 or later and retry with the current review. The review gate is shared by both scope hosts; no CLI floor or version negotiation is added.
- 2ade7ea: A serve records its serving state only while the row still holds the state its upload was computed from (#2577).

  - **`expected`.** `HostAdmin.setVerticalServing` takes an optional trailing `expected`, the serving state the caller read before its upload (null: nothing served). A row whose DO class set or migration tag no longer matches it is refused `precondition_failed` (`servingRaceRefusal`) before the #2178 gate, and nothing is written: those two are what the upload's migration was diffed from. Its ref and version are not compared, so a serve recorded meanwhile that moved only those is recorded over, as before. The control-plane serve passes what it read before uploading, so a serve that changed the class set during another serve's upload is no longer overwritten by a record diffed from the state before it.
  - **The class set and tag in the compare-and-set.** The compare-and-set on the host's own read now holds the DO class set and migration tag as well as the serving ref and version. A serve of a version that adds a class and a re-serve of the old version bring the ref and version back over a grown class set, and a record diffed from before them named classes and a tag the script no longer had, so the next upload re-declared a live class under a tag the runtime refuses.
  - **No retry.** As before, a refused serve has already uploaded the serving script. The promote answers that the in-place serve failed and to promote again, no longer adding that scopes still run the previous code, which is false after the upload. When the refused serve's own upload added a class, the runtime's tag is already past the record's and a retry cannot land: the promote says so instead (`promoting again cannot land until the record is repaired`). Two overlapping serves that both change the class set end there; only serialising serves would avoid it.
  - **Version skew (adapter-cloudflare).** The ControlPlaneDO's `setVerticalServing` keeps its name. Its `expected` gains optional `doClasses` and `migrationTag`: a coordinator from before sends the ref and version alone and gets the compare-and-set it had, and a DO from before ignores the two fields, so for the rollout window the class set and tag go unchecked and nothing is weaker than before. A new method name would have failed closed only after the upload had landed.
  - **kernel.** `migratesFrom` (the `expected` check) and `servesAsFrom` / `servedFromRow` (the compare-and-set in the unit that writes), run by both adapters.
  - **contract-tests.** The case on both adapters.

- a3160e2: `CloudflareScopeHost` takes `switchHoldSnapshotMs`, how long one read of the rewind hold serves a pass (#1819). It defaults to `SWITCH_HOLD_SNAPSHOT_MS` (2 s), so a deployment that sets nothing behaves as before. A rewind's settle is derived from it (half as long again, 3 s at the default) and cannot be set on its own, so it always outlasts the snapshot. The option exists so tests do not have to wait the production seconds.
- 1e5a5af: Vertical-defined connectors (D-64, proposed). A vertical can define its own connector, named `<namespace>.<name>`, and ship it with `substrat push`. The platform keeps the credential, the bindings, the connector's state and the sweep schedule, and runs the provider code in the vertical's own worker through the router, so the vertical's declared `outbound` hosts bound it. vertical-host: `defineConnectors`, `declareConnectorEvents` and `runConnectorCall` under `@substrat-run/vertical-host/connectors`; `mountPlatformSurface({ connectors })` serves `/internal/connector-probe` and `/internal/connector-call`. kernel: `ConnectionContext`, `ScopedConnectionContext` and `ConnectorRefusal`, the capability a connector is handed instead of `HostAdmin`; the connector and landing passes take `sweeperFor` / `binderFor` fallbacks. contracts: `connectionProvider` accepts one dot; the declaration, call and binding schemas; `deployManifest.connectors`, `permissionRegistry.connectors` and `pushedConnectorProblems`; the wire gate admits the router on the two connector paths. control-plane-api: the vertical connector sweeper, binder, inspector and dispatch handler, and the push routes refuse a connector grant the registry does not declare or reserves. cli: `substrat.connectors` is read, validated and pushed, and a connector's standing grants join the permission registry and its digest. router: the `ConnectorCalls` entrypoint. control-plane: the `CONNECTOR_CALLS` binding and the fallbacks at every connector lookup. dashboard: an app offers the connectors its vertical declares.

### Patch Changes

- Updated dependencies [170078f]
- Updated dependencies [3225234]
- Updated dependencies [0e2bc1c]
- Updated dependencies [0b19237]
- Updated dependencies [2ade7ea]
- Updated dependencies [af79679]
- Updated dependencies [1e5a5af]
  - @substrat-run/contracts@0.164.0
  - @substrat-run/kernel@0.164.0

## 0.163.0

### Minor Changes

- ad35e20: A staff restore or import on a Cloudflare host the control plane runs lands with the directory's current permission state (#2555).

  - **adapter-cloudflare, the load.** `restoreScope` and `importScope`, on a host with `scopeLocalPermissions`, write what a fan-out sends as the load's last step, in its own transaction: the tenant's roles, tenant-level tuples, entitlements and identity links, and the vertical's connection keys, each a full replace. What the directory has revoked since the dump was taken does not come back with it. The scope-level tuples are the dump's, and none is revoked.
  - **Judged in the load.** The role set is judged there against the roles, tombstones and seats the dump has just brought, asking only about the roles that state seats, stores or keeps a tombstone of. Refused: `forbidden`, `restore refused: ` or `import refused: ` followed by the in-unit sentence, and every row of the scope is as it was. An import refused there, or whose second read cannot land, takes down the scope it created: only one this call created and still `provisioning`, never an existing scope. That teardown is best effort, and a failing one files a staff-only ops-failure row. A retry with the same scope id imports.
  - **Flags.** The destination keeps its `permission_source` and `entitlements_enforced` through the load, never the dump's; the projection then moves them as a fan-out would. On a host without `scopeLocalPermissions`, only the flags are kept.
  - **A second read.** The directory is read again after the load. When it moved in between, the scope is projected once more, once, judged against the seats the load brought. The admin row records `reprojected`: `true`, `'refused'` or `'failed'`. A re-projection that cannot land fails the verb last. A restore, or an import onto an existing scope, is recorded first (and a restore's switches re-asserted); an import's own new scope is taken down. A refused one holds only until the next fan-out, and its refusal names the staff remedy: take the dump's seats in that role back, or define the role person-held again.
  - **Version skew.** The load is a new ScopeDO method, `importDumpProjected`: a host meeting an older ScopeDO is refused with nothing loaded. `importDump` is unchanged. A preview's snapshot still loads with `importDump`.
  - **kernel.** `loadedRoleSetRefusedRole`: a role set judged against a loaded scope's stored state, on `reservedRoleSetRefusal`'s walk, asking only about the roles that state has a part in.
  - **contract-tests.** `restoreRoleContractSuite` reads the scope's roles after a restore that follows a change to the directory's roles; its fixture takes an optional `readsRolesRemotely`.

- 60eb041: A promote judges a listed vertical's prod in the unit that moves the channel (#2565).

  - **The listing's rule, at promote.** `promoteVersion` refuses (`conflict`) to make an auto-admitted version a listed vertical's prod, with the sentence `setVerticalListed` refuses an auto-admitted prod with, now worded for both: `… a staff admit must vouch for it before it can be prod of a listed vertical`. A staff admit of that version lifts it, so rolling a listed vertical back to an older auto-admitted version now needs that admit first. Re-promoting the version prod already names is not refused while nothing else serves; if a different version serves (a failed serve), the retry would change what runs and is judged. Nothing already serving changes.
  - **`unlistedOnly`.** `promoteVersion` takes an optional `{ unlistedOnly }`, refusing (`forbidden`) any promote of a listed vertical. The control plane's promote route passes it for a builder, and keeps its own listed check, so a builder still meets the 403 before any other gate.
  - **Both read in the unit.** The vertical's `listed` and the version's admission note are read in the compare-and-set that moves the pointer, so a listing that lands while a promote is judged is seen.
  - **Version skew (adapter-cloudflare).** The ControlPlaneDO's `moveChannel` is replaced by `promoteChannel`, called through `reply`. A coordinator meeting an older DO is refused (`not a replied directory method: promoteChannel`), and an older coordinator finds no `moveChannel` on the new DO. Both write nothing.
  - **kernel.** `autoAdmittedProdRefusal` and `listedPromoteRefusal`, the two sentences.
  - **contract-tests.** The promote cases on both adapters.

- 2eedfee: Wire signing: the nonce store for signed calls pinned to a scope (RFC wire-signing §4, follow-on 5). A signed call that changes state and names its tenant and scope is accepted once; the same envelope sent again is refused as `replay`.

  - **kernel.** `WIRE_NONCE_DDL`: two spine tables in every scope's own storage, `_substrat_wire_nonces` (`nonce` primary key, `until_s` integer Unix seconds, indexed) and `_substrat_wire_nonce_count` (one row). `claimWireNonceIn` is the one claim both adapters make: in one transaction it purges up to `WIRE_NONCE_PURGE_BATCH` (64) rows whose window has passed, answers `false` for a claim after `until` or a nonce already held, `'full'` at `WIRE_NONCE_CAP` (180 000 live nonces), and `true` once it has recorded the nonce. `isWireNonceTable` and `isWireNonceWrite` mark the store as store-local. `WIRE_NONCE_FULL` is the cap's sentence.
  - **adapter-sqlite and adapter-cloudflare.** Both build the tables in `KERNEL_DDL` and expose `claimWireNonceLocal(tenantId, scopeId, nonce, until)`. The answer is `true` or `false`, and the store at its cap throws. On the hosted adapter the claim is a new ScopeDO method, `claimWireNonce`. It runs on the bookkeeping path, so it advances no write revision a carry fences on. On both adapters no dump carries the tables and no load takes them from one, so a load, restore, wipe or delete leaves the store empty, and a rewind leaves it as it was at the bookmark. There is no provisioned check: the call that provisions a scope spends its nonce there too.
  - **control-plane-api.** The platform's entry fills the verifier's nonce seam through the scope host the vertical registered with `mountPlatformSurface` (`platform-entry/nonce-store.ts`, `nonceStoreOf`). The seam now takes the tenant beside the scope. A bundle that registers no host, or a host from before the store, stays the `no-nonce-store` fault. A store that throws or is at its cap is the `nonce-store` fault, a 503 in every state. The readiness report adds a standing blocker on `signed-only` for the nonce store, which no record can show yet. The entry is re-emitted.
  - **contracts.** `WIRE_FAULTS` gains `unscoped`: a call that keeps nonces and names no scope, which no version's store can hold, is counted apart from a version with no store. The list only grows.
  - **contract-tests.** `wireNonceContractSuite`, run on both adapters.
  - **Version skew.** A version built before the store answers as it did: the `no-nonce-store` fault, handed on in `dual`. A call with no envelope never reaches the store. Under `signed-only`, a version without the store answers every scoped call that changes state with the fault, which is why the readiness report blocks on it.

### Patch Changes

- 6d1f0c7: HostAdmin's hostname and entitlement writes now commit with their audit row, on both adapters: `bindHostname`, `setHostnameStatus`, `setHostnameIssuance`, `unbindHostname`, `grantEntitlement` and `revokeEntitlement`. A refused audit insert leaves the state as it was, and a refused state write leaves no row. Each write reads its guard, its no-op judgement and its row's `before` in the same transaction; `bindHostname`'s demotion of the old canonical is in it too, so a refused bind leaves the old canonical in place. Audit row fields are unchanged, and a write that changes nothing still records nothing.

  On adapter-cloudflare these writes go through the ControlPlaneDO's `reply`: a new DO method `bindHostnameInDirectory`, and an optional trailing audit entry on `setHostnameStatus`, `setHostnameIssuance`, `deleteHostname`, `grantEntitlement` and `revokeEntitlement`. A coordinator from before this change keeps working against the new ControlPlaneDO; a coordinator from after it, paired with an older ControlPlaneDO, refuses these writes with `not a replied directory method: <name>` and writes nothing.

- 4301004: `setTenantStatus` refuses a tenant that is already `reaped` (#2574). A reap keeps a tombstone row, and a status change could set it back to `active` or `suspended`; the call now answers `conflict` (`tenant <id> is reaped and cannot change status`) and writes nothing, judged on the status the write's own unit reads.
- Updated dependencies [ad35e20]
- Updated dependencies [60eb041]
- Updated dependencies [2eedfee]
  - @substrat-run/kernel@0.163.0
  - @substrat-run/contracts@0.163.0

## 0.162.0

### Minor Changes

- 3310b4d: A CP-less deployment judges the role set a provision, a reconcile or a restore writes inside the transaction that writes it (#2531).

  - **adapter-cloudflare, provision and repair.** `provisionScopeLocal` and `projectRolesLocal` judge their role set again inside the projection's own unit, against the roles, tombstones and seats the scope holds as it writes, so a seat made after the first check is seen. Refused: `forbidden`, nothing written (no role row, tombstone, owner seat, receipt or enforcement flip). On a provision the module migrations have already run by then, as before.
  - **adapter-cloudflare, restore.** `restoreScopeLocal` and `restoreStagedScopeLocal` take an optional `roles` (with `tenantId`): the role repair is judged on the seats the dump has just brought and projected in the load's own transaction, answered `rolesProjected: true`. Refused: `conflict`, the scope keeps its rows and a staged load its stage.
  - **The refusal** is one fixed sentence naming the role key only: `role '<key>' is refused by the reserved-key rule, judged against the roles and seats this scope holds as the write lands (K-55); nothing was written`.
  - **Version skew.** The judged calls are new ScopeDO methods (`applyJudgedProjectionReply`, `importDumpJudged`, `commitStagedDumpJudged`): a host meeting an older ScopeDO is refused with nothing written. The old methods stay and behave as before. The directory fan-out is not judged (K-55).
  - **vertical-host.** `/internal/restore` and `/internal/restore-staged` hand the vertical's roles to the load, and repair with `projectRolesLocal` only when the load does not answer `rolesProjected: true` (an older adapter, or a retry answered as already applied).
  - **kernel.** `reservedRoleSetRefusedRole` (the set's walk, with the refused role's key) and `inUnitRoleRefusal` (the sentence).

### Patch Changes

- c880a1c: HostAdmin's role, grant and org writes at a tenant node now commit with their audit row, on both adapters: `defineRole`, and `assignRole`, `grant`, `grantToOrg`, `grantToSystem` and `grantToConnection` with no scope, plus `createOrg` and `addMember`. A refused audit insert leaves the state as it was, and a refused state write leaves no row. The guards these writes judge are read in the same transaction: the role's reservation, the org a grant or a membership names (one deleted meanwhile is refused `not_found`), the connection a grant names, and the role a definition replaces, which is its row's `before`. An audit row's fields are unchanged, and a write that sets the value already held still records a row.

  At a scope node the tuple lives in the scope's own store, so `assignRole`, `grant`, `grantToOrg` and `grantToSystem` there still write the tuple and then the row. `grantToConnection` at a scope node now commits its directory record and its row first, then delivers the tuple. If the delivery fails, the call throws and the record and its row stand without the tuple. On adapter-cloudflare a reconcile re-seats the tuple from the record. adapter-sqlite has no re-seat from the record, so a re-grant delivers it. On adapter-cloudflare a tenant-level `grantToConnection` now also fans out to the tenant's scopes, as `grant`, `grantToOrg` and `grantToSystem` do, so a scope-local scope holds it without waiting for a reconcile. Like theirs, that fan-out runs after the grant and its row have committed: when a scope refuses the projection, the call is rejected with `conflict` while the grant stands, `reconcileTenantProjection` brings the refusing scope up to date, and a retry of the grant records a second audit row.

  On adapter-cloudflare these writes now go through the ControlPlaneDO's `reply`, with new DO methods `assignTenantRole`, `writeOrgTenantTuple`, `grantConnectionInDirectory` and `insertOrg`, and an optional trailing audit entry on `defineRoleOrRefusal`, `writeTenantTuple` and `writeTenantSystemGrant`. A coordinator from before this change keeps working against the new ControlPlaneDO. A coordinator from after it, paired with an older ControlPlaneDO, refuses these writes with `not a replied directory method: <name>` and writes nothing. The workers that make these writes export the ControlPlaneDO class their own host calls, so the two ship together.

- Updated dependencies [3310b4d]
- Updated dependencies [7d71f13]
  - @substrat-run/kernel@0.162.0
  - @substrat-run/contracts@0.162.0

## 0.161.0

### Minor Changes

- 1e7e16e: The introspection reads a vertical makes by scope id alone refuse a scope the deployment does not hold (#2544), as the size reads do (#2541). Reaped, never provisioned here, or carried away: `conflict` with the shared sentence, not an empty answer.

  - adapter-cloudflare: the scope object answers each read as `…IfHeld`, the held check and the read in one call. Covers the event reads (`facetEventsLocal`, `eventEffectsLocal`, `invocationEventsLocal`, `deadLettersLocal`, `eventCauseLocal`, `entityHistoryLocal`, `lifecycleFlowLocal`, `operationSeriesLocal`), `appliedMigrationsLocal`, `migrationBookmarksLocal`, `introspectScopeTables`, `undrainedEventsLocal` and `redrainCountLocal`.
  - adapter-sqlite: the same `*Local` verbs, refused from the directory before any store file is opened, so a gone scope never gets one. `queryScope` and `readScopeTable` share their bodies with these verbs and record exactly what they did.
  - contract-tests: `introspectionReadsContractSuite` (a case per read: held, reaped, never provisioned), and `TEST_LIFECYCLE`.
  - kernel: `ScopeNotHeld`, and `EventDrainReport.notHeld`. An active scope its deployment does not hold is counted by the Tier-2 event drain and said in the sweep's log line; it is no longer an `errors` entry, so the failure digest does not mail it on every tick. It is filed as one staff ops-failure (no tenant), and again only after a week without one. A scope reaped or archived since the listing, or re-pointed by a carry under the read, is nothing to ship rather than a fault (`notHeldIsBenign`). This differs from the storage gauge (#2549), which records an active scope its deployment does not hold as that scope's error: a failed size read is that day's reading, while a drain that cannot read is a standing condition with nothing to retry.
  - control-plane-api: a scope's health answers 200 for an active scope its deployment does not hold, with `roleCount: 0` and `roleProjectionEmpty: true`, rather than refusing the route.

- 8bb7be5: A role a release drops is kept as a tombstone, and the reserved-key rule reads a system-held one as the definition it was (#2531).

  - **adapter-cloudflare: `applyProjection` tombstones instead of deleting.** A CP-less provision, reconcile or restore repair that leaves a tenant's role out of its set now marks that role's row revoked (`revoked_at`, the column the table already has), keeping its keys and holder, rather than deleting it. A row already tombstoned keeps its first `revoked_at`, and a role the set names again is written live, which clears it. Tombstones are kept for good, as evidence (K-21). **Authorization is unchanged:** every reader that expands a role (the local checker's `getRole`, the lockout repair's effective-grant query, `roleStateHere`'s `roles`) skips a revoked row, so a seat in a dropped role grants nothing, exactly as when the row was deleted, and grants again once the role is added back. No migration, no new table or column; what changes is that dropped rows stay in the scope, and in its dumps.
  - **The rule (kernel).** `StoredRoles` gains an optional `dropped`, and `reservedRoleSetRefusal` judges a key with no live row against its tombstone when that tombstone is **system-held**: a re-add as system-held is not refused for a seat in it, and a re-add as a person's role counts its keys as reserved. A person's tombstone, or one with no holder, counts as no definition stored, as before. This is parity with keeping the role defined across releases, not proof the seat is a host principal's. `dumpRoleState` returns a dump's tombstones as `dropped`, so a restore's pre-check sees them too.
  - **The wire.** `RoleState` (the vertical's `GET /internal/role-state`, adapter-cloudflare's `roleStateLocal`) gains an optional `dropped`, and control-plane-api's `VerticalClient.roleState` reads it, so a promote judges with the tombstones its reconcile will. A deployment that predates tombstones sends none, and a control plane that predates them strips the field; either way the promote is as strict as before. adapter-sqlite has no release projection, drops no role and sends none.
  - **Scope health counts the roles in force.** contracts' `ScopeTable` gains an optional `liveRowCount`: for any table with a `revoked_at` column, a vertical's own included, the number of its rows whose `revoked_at` is null, a count by that column and nothing more. For the platform's tables that tombstone (`_substrat_roles`, the tuple tables) that is what is in force; for a vertical's table it is whatever the column means there. Both adapters' table listings answer it. control-plane-api's `GET /tenants/:tenantId/scopes/:scopeId/health` reads `roleCount` from it, so a projection holding only tombstones still reports `roleProjectionEmpty` (#321); the console and `substrat scope health` show the same count. A deployment from before #2531 answers no `liveRowCount` and kept no tombstones, so its `rowCount` is that count. The Data view keeps paging every row, tombstones included.

- 2dfc19b: A staff restore or import on a host the control plane runs judges the tenant's roles against the dump before loading it (#2555).

  - **`restoreScope` and `importScope` can now refuse.** The load brings the dump's scope-level seats under the tenant's roles as the directory stores them now, so the roles the dump seats or stores are judged first, against the dump's own role rows and seats, by the rule a CP-less restore already uses. A dump holding a seat in a role the directory has since made `holder: 'system'` is refused unless the dump stores that role system-held itself. A dump with no role rows (a pure-SQLite scope file, or a Cloudflare scope that reads its roles over RPC) cannot say which definition its seats were made under, so such a seat is judged as a person's: on such a host, a scope holding a seat in a system-held role cannot be restored from its own export. No role is system-held on such a host today.
  - **What the caller sees.** The verb throws `forbidden` with one of two fixed sentences naming the role key only; the second says the dump carries no definition of the role. The control plane's restore route answers it as any dump it cannot load: 422, with the sentence in `detail`.
  - **Nothing moves on a refusal.** A restore is refused before the orphan-sweep fence and the load; an import before its scope is created. The pure host judges again inside the load's transaction, and an import refused there takes the scope it created down again, best effort: a teardown that fails files a staff-only ops-failure row and the refusal is still the answer.
  - **A preview's snapshot is not judged**: it copies a live scope of the same host at once. It still runs the store check.
  - **kernel:** `dumpRoleRefusal(roles, reservations, dump, now)` is the one helper both adapters call, built on `reservedRoleSetRefusal`'s own walk.
  - **contract-tests:** `restoreRoleContractSuite`, run on both adapters (on Cloudflare with and without scope-local permissions).

- 5279112: An attachment can be read back as a stream, so a file is never held whole on its way out (#2514, the deployment side):

  - **`ScopeAttachments.openStream(id)`** and **`ScopedConnectorConnection.openAttachmentStream(id)`**, on both adapters: `open` and `openAttachment` with the bytes as a `SizedByteStream` read from the blob store as the consumer reads it. The read permission is checked first, before the store is touched, and an unknown id is `null`, as before. The buffered methods are unchanged.
  - **The integrity check moves to the stream.** The length is the record's `size`; a stored object of another size is refused before a byte is read. The sha256 is checked as the bytes pass, and the chunk that completes the file is held back until the digest matches: a mismatch, a short object or a long one errors the stream instead, so a consumer that has received all `size` bytes has received bytes that matched the record. The held-back chunk is at most 1 MiB (`VERIFIED_STREAM_CHUNK_MAX_BYTES`). New kernel exports: `verifiedStream`, `openAttachmentByteStream`, `bytesStream`, `OpenedAttachmentStream`.
  - **`TenantBlobStore.getStream?`**, optional: R2 hands back the object's own body, the pure adapter reads the file 64 KiB at a time. A store without it is read with `get` and handed on as a stream.
  - **`GET /internal/connector-attachment/:id` streams** when the host has `connectorAttachmentOpenStreamLocal` (the Cloudflare host does): same path, same shape, sent at the record's size, so a body cut short by a mismatch is an error at the reader, never a shorter file. A reader that buffers, the platform's client as it stands, reads it unchanged, and a host without the method is answered from the buffered read.
  - **`VerticalClient.connectorOpenAttachment` holds what it reads to the record.** A body that breaks off, which is how a streaming deployment refuses bytes that do not match, is a `ControlPlaneError` 502 with code `internal` ("failed its integrity check"), never a bare network error. So is a whole body whose length or sha256 is not the record's.
  - **`ConnectorDelegation.openAttachmentStream?`**, optional for older embedders: without it a streamed open falls back to `openAttachment` and hands the buffer on as a stream.

  No new route, so a deployment built before this keeps answering the read in full; nothing has to be re-pushed for it to keep working. The request is a GET with no body, so the wire signer binds it whole and it is not on the `signed-only` flip gate's list.

- 5d2db6c: The table page and the SQL console refuse a scope the deployment does not hold (#2563), as the other introspection reads do (#2544): `conflict` with the shared sentence, not an empty answer, and on Cloudflare the one call into the scope's object is refused inside it, with nothing stored for a scope that is gone.

  - adapter-cloudflare, adapter-sqlite: `introspectScopeTable` and `introspectScopeQuery` are guarded (Cloudflare: the single-call `introspectTableIfHeld` / `introspectQueryIfHeld`; SQLite gains both, refused from the directory). The carry's read of a wiped copy's tombstone is `readTombstoneTable`, which is not guarded.
  - vertical-host: `GET /internal/tables/:table` guards when `held=1` (strictly that value) and reads as before without it; `POST /internal/query` is guarded. A control plane that predates the flag keeps working against this vertical.
  - control-plane-api: `VerticalClient.readScopeTable` sends `held=1`; the new `readTombstoneTable` sends nothing and is what the carry and the copy cleanup call. A vertical that predates the flag ignores it.
  - contract-tests: `introspectionReadsContractSuite` covers the table page and the console.

- 14ce171: The fleet walk (RFC wire-signing, follow-on 4): a key listed, rotated, dropped or withdrawn now reaches every deployed script, not only the ones an upload happens to reach. A version's own script, the one a preview is routed to, is uploaded once at its push, and until now nothing rewrote its key lists.

  `@substrat-run/control-plane-api` adds `POST /wire-auth/walk`. It brings each script the registry names (each vertical's serving script and every version's own script) to what the control plane's settings give now: both public key lists, the script's own name and `dual`, or none of them. It changes only those four settings, through the runtime's script-settings endpoint (`createWfpWireSettingsApi`, passed as the new `wireSettings` option), without uploading the script again. Every other binding goes back as it was read, and a secret is never read or sent. The walk is run by a person: it takes a staff sign-in, never a service token, and does a dry run unless the body says `apply: true`. Each pass walks at most `limit` scripts and answers the cursor the next one starts from. A script whose record already says it carries what is given is not read, so where the rollout was never set a pass makes no call to the runtime; a confirming pass (`confirm: true`) reads every recorded script instead, and ends every walk before a key is dropped. A script with no record is read back first: one that runs without the platform's entry is skipped (`no-entry`), never given lists or recorded as verifying. One script's failure is recorded as an operational failure (`wire-walk`) when the pass applies, and the pass goes on; a dry run files nothing and releases nothing, and a vertical deleted since it was listed is passed over. When the read after an update differs, or the served version moved under it, the script is held. Its record carries `walkHold`, naming the bindings that differed, never a value, and stating only what is so: the record as it stands when the hold is written, or for a script with no record a new `withheld: 'unverified'` that claims no lists. A script the walk wrote and could not confirm is never left without a hold. Later passes leave it alone until a person names it in `release` or an upload of it writes a fresh record. The walk is not to be run while a push or promote of the same vertical is in flight. `wireUploadGiven` and `wireEntryOf` split `wireUploadFor`, so a walked script and an uploaded one are given the same.

  `@substrat-run/contracts` adds the record's optional `walkHold`, the `unverified` reason (only beside a hold), and the `walkWireAuth` admin action. `@substrat-run/kernel` adds the optional `HostAdmin.recordWireWalk`, which writes one `walkWireAuth` row per pass, and its `WireWalkAudit` entry. A capability record is now written only for a vertical the registry holds: `recordWireAuth` refuses any other slug as `not_found`, in the same directory transaction as the write, so a later registrant of a slug never reads a record of an upload made before it held the slug. Every upload records after its vertical is registered, so this refuses only a write that raced the vertical's delete, and the uploader reports that as its operational failure. Both adapters implement it, and `@substrat-run/contract-tests` holds them to it, a directory restore included. The dashboard's admin log reads the new action as "walked wire auth".

### Patch Changes

- d52ad61: HostAdmin's tenant and vertical directory writes now read their audit row's `before` and judge their guards in the same transaction that writes, on both adapters. That covers the listing, install-block, tenant-provisioner and email-sender flags, the publish request, delete (and its bound-scope refusal), admit and reject, the "prod is not auto-admitted" listing guard, whether a published version self-admits on a private vertical, and the serving state. The tenant status, name and reap writes on adapter-sqlite are covered as well (adapter-cloudflare already read them in the write's unit). An audit row's fields are unchanged.

  One behaviour change: `setVerticalServing` is now a compare-and-set on the serving ref and version its gate judged. A serve that loses that race is refused with `precondition_failed` (kernel `servingRaceRefusal`) and writes nothing to the directory. Nothing retries it. The control-plane serve that calls it has already uploaded the serving script, and it passes the refusal up. Until a serve lands again, the script runs that serve's code while the directory names the other serve's; before this change the last writer won instead. The compare-and-set holds the host method's own read, not the serving state the caller read before its upload.

  On adapter-cloudflare these writes now go through the ControlPlaneDO's `reply`, with new `admitVersion` and `rejectVersion` DO methods. A coordinator from before this change keeps working against the new ControlPlaneDO. A coordinator from after it, paired with an older ControlPlaneDO, refuses these writes with `not a replied directory method: <name>` and writes nothing. The workers that make these writes export the ControlPlaneDO class their own host calls, so the two ship together.

- 7d34c2c: A platform intent's journal no longer carries text from beyond the scope that raised it (#2556, after #2554). The scope's vertical reads that journal (`lastError`). Three intents can fail with text that belongs to another deployment or another tenant: a peer call answered by the target vertical's deployment, and `provision-tenant` and `set-entitlements` once they act on the managed tenant and its deployment. For those, the journal now says what failed and at which step, under the platform's own reference, for example `the call to 'crm' (operation 'customer/list') did not complete at its deployment (reference <ulid>)`. The failure's text goes to a staff-only ops-failure row under the same reference. The journaled attribution keeps its origin and code, but no longer a permission key read from that text.

  - **A pass that leaves the intent pending** files staff's row once per intent and sentence (`stage` `transient`). The row opens with the sentence the scope was told (`platform intent <id> pending (<sentence>): <text>`), after the upstream marker. The marker is read from the failure's own text alone, because a sentence can quote the caller's input (a peer call's operation). Marker spellings in the opening are neutralised. A later pass whose sentence is the one its previous settle journaled reuses that reference for 24 hours, after one ledger read by the reference confirms the row, and files nothing. So a stuck intent reaches the staff digest once a day, not on every pass. A pass that fails at a different step journals a different sentence, so it files its own row under a new reference. If the ledger cannot be read, the pass files anew and leaves staff a `transient-lookup` note naming the reference it could not confirm.
  - **A terminal settle or the attempt ceiling** files the pair it already filed (#2554), and the journal names that pair's reference.
  - **Every other refusal** the platform writes about the scope's own tenant (an undeclared peer, a target that is not installed, a refused payload) is journaled as before. The one exception is `set-entitlements` finding no deployment for the managed scope. It now names the payload's own ids (`no deployment is bound for scope <id> of tenant <id>`), not the vertical that scope runs.

  The tenant slug refusal no longer names the tenant that holds the slug, on either adapter: `tenant slug '<slug>' is already taken (slugs are unique)`. Subject erasure reaches the new staff row as it reaches a pair. In the kernel, `withheldStaffFailure` builds that row. It takes an optional `opening`. In contracts, `withUpstreamReference(raw, opening?)` puts that opening after the marker, `neutralUpstreamMarkers` neutralises marker spellings, and `withoutUpstreamReference` reads a staff row's text past its marker.

- 91a5ea1: The platform reads an attachment back from a vertical's deployment as a stream, so a hosted connector never holds the whole file (#2514, the platform side):

  - **`VerticalClient.connectorOpenAttachmentStream`**: `connectorOpenAttachment` on the same route, with the bytes handed on as they come off the response. They are held to the record in the response header: its size, and its sha256 checked as they pass, with the last chunk held back until the digest matches. A body that breaks off, runs short or long, or does not match errors the stream with a `ControlPlaneError` 502 (`code: 'internal'`), the refusal the buffered read gives. A deployment built before streamed reads answers the same route in full, and the stream is held to the same checks.
  - **What a stream error means**: such a refusal can land after every chunk but the held-back last one, so it ends in `STREAMED_ATTACHMENT_UNVERIFIED` ("the bytes delivered before this error are a prefix of an unverified file: discard them…"), never "nothing was read".
  - **Time**: `deadlineFetch`'s bounds. The call's timeout runs until the caller's first read of the stream; from then, the body errors after `STREAM_IDLE_TIMEOUT_MS` without a byte, or `STREAM_MAX_DURATION_MS` in all. A deployment too slow to answer at all, or to keep sending, is a `ControlPlaneError` 504 (`code: 'unavailable'`). The bounds are set with `VerticalClientOptions.attachmentStream`; each must be a whole number of milliseconds up to an hour, and anything else is refused in words before a request is sent.
  - **The control plane's connector delegation** has `openAttachmentStream`, so `conn.openAttachmentStream` in a hosted dispatch streams end to end.
  - **`runtimeSha256()`** (kernel): what makes the runtime's own running SHA-256 where it has one (workerd's `crypto.DigestStream`), `undefined` elsewhere. The client checks streams with it by default, and makes a digest only once there is a body to check. `VerticalClientOptions.attachmentStream.sha256` supplies one where the runtime has none. The Cloudflare adapter's `workerdSha256` is now built on it.

- Updated dependencies [d52ad61]
- Updated dependencies [7d34c2c]
- Updated dependencies [1e7e16e]
- Updated dependencies [8bb7be5]
- Updated dependencies [2dfc19b]
- Updated dependencies [5279112]
- Updated dependencies [91a5ea1]
- Updated dependencies [81a07aa]
- Updated dependencies [14ce171]
  - @substrat-run/kernel@0.161.0
  - @substrat-run/contracts@0.161.0

## 0.160.0

### Minor Changes

- 8e8af88: Attachment bytes beside the storage gauge (#2501). The stored gauge measured scope databases only. The scheduled pass now also reads what each due scope's attachment rows sum to, in the same attempt, and keeps it as its own day row, with the database sample's rules: the day's latest reading, and thirteen months of days. A scope reap keeps them until retention, as it keeps the scope's database days (#2515). A reaped tenant and a deleted fork forget them. `/meters` serves it as `storage.attachments {bytes, sampled}`, beside `bytes`, never in it: the basis stays the scope databases, and attachments stay in `excluded`. The figure is what each scope's rows record, not what the blob store holds: an orphan blob no row names is not in it, and a fork or snapshot that is itself a stored scope counts its copied rows again, though they name the parent's blobs.

  - contracts: `storageGauge.attachments`.
  - kernel: `ATTACHMENT_BYTES_SQL`, the `_substrat_scope_attachment_storage` table in `SCOPE_STORAGE_DDL`, `listScopeAttachmentStorageRows`, `attachments` on a storage reading, and the storage phase's optional `readAttachments`, bounded by `storeReadTimeoutMs` like the store read. A deployment that cannot read attachment bytes (`StorageReadUnsupported`) is neither a failure nor a size of 0. A failed attachment read keeps the database sample and the store reading, and is the scope's error. Also the optional `HostAdmin.scopeAttachmentBytes`, the co-located read, access-logged.
  - adapter-sqlite, adapter-cloudflare: the table, the co-located read, and the scope DO's `attachmentBytes`. contract-tests holds both adapters to them, from an upload to `/meters`.
  - vertical-host: `GET /internal/attachment-size`, behind the same platform gate as every `/internal` route, answering 501 on a host without `attachmentSizeLocal`.
  - control-plane-api: `VerticalClient.attachmentSize`.
  - control-plane: the storage phase reads attachment bytes through the deployment that holds each scope, found once per scope for both reads.

  No existing retention changes.

- dc3b911: Meters 1 and 2, kept daily (#2501). `/meters` recomputes its reading on every call, so a past day's reading was gone. The platform sweep now keeps one row per (UTC day, tenant), taken by the first pass of the day: the tenant's status and whether it is billable, its scopes by effective status, the same counts split by vertical, and every grant (key, plan, expiry) with whether it was live at the snapshot's instant.

  - contracts: `meterDay`, `meterDayVertical`, `meterDayGrant`, `meterDayTake` (the record of a day, with `failingSince`/`failingCount` while a run of failures lasts) and `meterDaysReading`.
  - kernel: `METER_DAYS_DDL` and its statements, and the sweep's opt-in `meterSnapshot` phase. One directory transaction reads the tenants, their scopes and their grants, folds them with `foldMeterReading` and writes the day, so a kept day follows the same billable rule as `/meters`. A reaped tenant has no row. The first pass of the day takes it, and the later passes of the day do nothing. It runs after the scheduled work, just before the request rollup and the access-log drain, with a 30-second deadline. A failed attempt writes nothing and the next pass of the day tries again. A run of identical failures, across midnight too, reaches `report.errors` once, and the report's `streak` carries it on every pass until a snapshot is taken. Options that would misconfigure it are refused. Also four optional `HostAdmin` methods (`recordMeterDay`, `listMeterDays`, `listMeterDayTakes`, `pruneMeterDays`). The snapshots prune by the request rollup's horizon, `BILLING_ROLLUP_RETENTION_MONTHS`, still `null`, so nothing is pruned.
  - adapter-sqlite, adapter-cloudflare: the two directory tables, created on start, and the methods. contract-tests holds both adapters to them.
  - control-plane-api: the staff-only `GET /meters/days` (by default the 31 days ending today, narrowed with `tenantId`, with the record of each day) and `readMeterDays` on the staff client.
  - control-plane: the scheduled pass takes the day's snapshot, and its log line names the day taken and a failing run (error, start, attempts) on every pass it lasts.

  No existing retention changes.

- 95bdb79: A prod promote is refused when the release's roles would hold a scope's reconcile (#2446).

  - **The promote asks the scopes it moves.** When a pushed vertical's release declares a system-held role, `POST /verticals/:slug/channels/prod/promote` reads, before anything moves, the roles each scope the promote would move onto it stores and the role keys seated there: every live (`active`, `suspended`) primary scope already on the serving script, and a private vertical's owned installs the adopt moves. It judges the release's role set with the reconcile's own rule (`reservedRoleSetRefusal`, through the new `releaseRoleSetRefusal`) and the reservations the release's registry marks. A scope that would refuse it, a seated person's role made `holder: 'system'` among the cases, refuses the promote with a 409 (`roleRefusals`, narrowed to the caller's tenant), and nothing is served, adopted or moved. The digest and export-break acknowledgements do not pass it; only staff's `roleStateUnjudged` (below) skips the read.
  - **Who is asked nothing.** A release with no system-held role and no role key its registry leaves undeclared (`releaseRolesAskScopes`), and an embedded vertical, whose roles are its host's and not defined by any reconcile of the registry.
  - **Bounds.** One promote reads at most `roleStateScopeCap` scopes (default 500), eight at a time in (tenant, scope) order. A promote that would move more is refused with a 503 that names the two ways through, never judged in part: raise `roleStateScopeCap`, or, as staff, promote with the new `acknowledge.roleStateUnjudged` (contracts' `promotionAcknowledgement`), which skips the read and is recorded in the promote's audit row with the other acknowledgements. A confined caller sending it is refused (403).
  - **Skew.** A deployment that predates the read, by its route (404) or by its scope host's `roleStateLocal` (the route's 501), is moved unjudged; the promote counts it in its answer (`roleStateUnread`) and logs `promote.role-state.predates`. Its reconcile still refuses a role set it cannot define. Any other failed read refuses the promote with a 502 and nothing moved (`roleStateUnreadable`), and what the deployment answered is logged (`promote.role-state.unreadable`).
  - **Who sees what.** A confined caller sees only its own tenant's scopes by id in every one of these answers, every other tenant as a count, and never what a deployment answered; staff see the scopes and the detail.
  - **New surface.** vertical-host: `GET /internal/role-state?tenantId&scopeId`, behind the platform gate every `/internal` route has, read-only, answering the optional `VerticalScopeHost.roleStateLocal` (501 without it, which a promote counts as predating the read). It names role keys, permissions and holders, never a principal. adapter-cloudflare and adapter-sqlite: `roleStateLocal(tenantId, scopeId)`. kernel: `RoleState`, `registryReservations`, `releaseRoleSetRefusal`, `releaseRolesAskScopes`. control-plane-api: `VerticalClient.roleState` and the `roleStateScopeCap` option. contract-tests: `roleStateContractSuite`.

- 69868f3: Daily request rollup, kept for billing (#2501). The platform sweep now reads each closed UTC day of the router's Analytics Engine request datapoints and keeps one row per (day, tenant, vertical, scope) in the directory before the datapoints age out: the total routed, and its split by status class and 429s. Every count is an estimate (`sum(_sample_interval)`), marked `estimated: true` on every row.

  - contracts: `requestDay` (the total and its split, with the split held inside the total), `requestRollupDay` (with `saturated`, and `failingSince`/`failingCount` while a run of failures lasts), `requestRollupReading`, a strict `utcDay`, and `ROUTER_REQUEST_POINT`, the router datapoint's published ordinals.
  - kernel: `REQUEST_ROLLUP_DDL` and its statements, `RequestRollupSaturated`, and the sweep's `requestRollup` phase. It runs after the scheduled work, just before the access-log drain, and reads one closed day per query, oldest unread first, at most seven a pass, up to 88 days back. Each read has a 30-second deadline. A failed read writes nothing, is retried after an hour, and ends the pass's reads. A run of identical failures reaches `report.errors` once, and the report's `streak` carries it on every pass until a read succeeds, including the passes between retries, which take it from the newest attempt on record. A saturated day (more groups than one read answers) is recorded `saturated` and not read again, and the days after it go on. Options that would corrupt the history are refused. Also four optional `HostAdmin` methods (`recordRequestDay`, `listRequestDays`, `listRequestRollupDays`, `pruneRequestDays`), and `BILLING_ROLLUP_RETENTION_MONTHS`, `null` until a billing horizon is set, so nothing is pruned.
  - adapter-sqlite, adapter-cloudflare: the two directory tables, created on start, and the methods. contract-tests holds both adapters to them.
  - control-plane-api: `createRouterRequestDayReader` (asks one row past the 50,000-group ceiling, refuses only above it), the staff-only `GET /meters/requests` (by default the 31 days ending today), and `readRequestRollup` on the staff client.
  - control-plane: the scheduled pass runs the rollup when the Analytics Engine credential and `ROUTER_ANALYTICS_DATASET` are set, and its log line names days read, a failing run (error, start, attempts) on every pass it lasts, between retries too, and saturated days.

  No existing retention changes.

- 6b49305: The reserved-key rule's paths left unjudged by #2447 are decided (#2531).

  - **vertical-host: the owner hand-over needs the person's door.** `POST /internal/owner-transfer` now answers 501, before the owner record moves and with nothing seated or revoked, when the scope host has no `scopeRoleRefusal`. Such a host predates the person's door and would seat the new owner through the platform's door. The message asks for the adapter beside `@substrat-run/vertical-host` to be upgraded. This is an availability change for a skewed pair only: a vertical that pins this `vertical-host` with an adapter from before the person's door cannot hand its owner seat over until it upgrades the adapter.
  - **adapter-cloudflare: the ScopeDO's one-row projection RPCs are removed.** `projectRole`, `projectTenantTuple` and `revokeProjectedRole` had no shipped caller, and wrote what they were handed without judging it. Every projected role row now arrives through `applyProjection`. No wrangler migration is needed; a test seeds such rows straight into the scope's storage instead.
  - **Decided and left as is**, each stated in K-55 and on the permissions page: data copies the platform or staff make (an in-deployment snapshot, a staff restore or import on a host the control plane runs; the stale projected roles such a restore leaves are #2555), the directory fan-out, the platform's role doors (the record of a principal's kind belongs with the host principal's lifecycle, or #1824 part 2), a role defined on a Cloudflare coordinator for a tenant with no scope yet, the owner grants an install gives, a key reserved only through a schedule on a host that registers no modules, and the coordinator's scope-seat read before the ControlPlaneDO's `defineRole`.

- 5147141: The reserved-key rule now holds where a host defines or seats a role itself (#2447).

  - **Defining a role is judged.** `HostAdmin.defineRole` on both adapters, and the role set the Cloudflare host's `provisionScopeLocal` and `projectRolesLocal` project into a scope, throw `forbidden` before anything is written when a person's role (holder omitted or `person`) would hold a key a module reserves to a system principal, or a system-held role would hold a key a module declares for a person. A redefinition is judged against the role it replaces and its seats: a key it adds meets the same rule, a system-held role redefined as a person's counts its old keys as reserved, and a role cannot be declared `holder: 'system'` while anyone but a system principal holds a seat in it (in any scope not reaped, tenant-level seats read from the directory) unless it is already stored system-held, whether its stored row is a person's, a pre-#2444 row with no holder, or absent. A first definition of a key nobody holds is judged by the key rules alone. So a role assigned through a door can no longer be widened afterwards, by a key or by a holder change. A definition is never refused for a key it takes out, only for a reserved key it still holds.
  - **The owner's seat is a person's.** `provisionScopeLocal` refuses an `ownerRoleKey` whose role carries a reserved key or is declared `holder: 'system'`. The owner hand-over (`/internal/owner-transfer`) asks the new optional `scopeRoleRefusal(scopeId, roleKey, 'person')` before the owner record moves and refuses with a 409 ("Nothing was moved"), which the platform audits as refused; a repeat of a finished hand-over is still a 200, and a resend of an open one whose seat is now refused is a 409 saying the record already moved. It seats through `assignScopeRole(…, 'person')`. `assignScopeRole` keeps the platform's door by default.
  - **Every person's door refuses a role stored `holder: 'system'`**, from the stored holder alone, so a host that registers none of the modules still keeps a system-held role from a person.
  - **A host that registers no modules** counts every key one of the tenant's system-held roles holds as reserved when a role is defined.
  - **A key a host knows nothing about is admitted, deliberately.** A host judges only the modules it registers or lists and the tenant's system-held roles; push judges the whole surface. A key reserved only through a schedule's `permissions`, which no system-held role holds, is not caught on a host that does not register its module (#2446).
  - **A release push admits can be refused at reconcile.** Push cannot see seats, so a release that makes a seated person's role `holder: 'system'` passes push and promote, and each scope's `provisionScopeLocal` then refuses it (`forbidden`, naming tenant, scope and role) wherever anyone but a system principal holds a seat in that role, on every pass. Nothing is written, but that scope's whole reconcile is held, its other roles, new schedules' grants, connection grants and entity-grant retirements included. The remedy is per scope: take those seats back, or ship a release that keeps the role person-held. A push- or promote-time refusal belongs with #2446.
  - **A system-held role stored before holders were recorded cannot be upgraded while its host principal is seated.** A role stored on adapter 0.154 or 0.155 that never reconciled under 0.156 to 0.159, or a dump taken before 2026-10-21, keeps no holder, and declaring it `holder: 'system'` with its host principal seated is refused: on every CP-less reconcile (take the seat back, reconcile, seat it again), and at a restore (409, nothing restored; the only remedy is a new role key). No vertical in this repository uses a system-held role.
  - **Nothing is revoked.** A refusal writes nothing, so a seat that already holds a key reserved after it was seated keeps working, and a directory fan-out of a stored definition is projected as it is, never judged again.

  New kernel exports: `reservedRoleDefinitionRefusal`, `reservedRoleSetRefusal`, `noteDeclaredKeys`, `dumpRoleState`, `SCOPE_SEATED_ROLES_SQL`, `TENANT_SEATED_ROLES_SQL`, `SEAT_HOLDING_SCOPE_STATUSES`, and the `DumpTable`, `HostReservations`, `RoleShape` and `StoredRoles` types. This is the complete list of what the kernel newly exports. `VerticalScopeHost` gains the optional `roleSetRefusalLocal(scopeId, roles, dump?)` and `scopeRoleRefusal`, and `assignScopeRole` an optional `door`; `CloudflareScopeHost` implements all three. The ScopeDO gains the `reservationHere` and `roleStateHere` RPCs, and the ControlPlaneDO gains `defineRoleOrRefusal`, which takes an optional reservation and `seatedInScopes` and answers `{ before } | { refused }`. Its `defineRole` keeps the shape an older coordinator reads (the previous role, or null), is judged the same way, and throws a refusal. `pnpm lint:role-seat-paths` (new, in CI) refuses a host path that seats or defines a role without asking the rule. No migration and no persisted shape change. Grants a host seats itself (an install's owner grants, on a host that does not register the vertical's modules) are not covered yet; push refuses a reserved key there.

- a06e284: The vertical-side size reads refuse a scope the deployment does not hold (#2541). `/internal/database-size` and `/internal/attachment-size` take a scope id and nothing else, and addressed the scope's storage without asking whether this deployment still held it. For a scope that was reaped, or never provisioned here, that woke an empty storage object and read it as zero. A scope this deployment does not hold, or holds only as a copy a carry wiped, is now refused `conflict` on both reads, and the storage gauge no longer reads it as a size of 0: it skips a scope the directory has since reaped or archived (or no longer has), and records every other status as that scope's error.

  - kernel: `scopeNotHeldRefusal`, the one sentence both adapters refuse with.
  - adapter-cloudflare: the scope DO answers `databaseSizeIfHeld` / `attachmentBytesIfHeld`, the held check and the read in ONE call (a reap or wipe cannot land between them), read without migrating, and `databaseSizeLocal` / `attachmentSizeLocal` make that one call. A wiped carried copy, which used to read 0, is refused, and so is a reaped scope's tombstone.
  - adapter-sqlite: `databaseSizeLocal` / `attachmentSizeLocal`, the same two reads by scope id, refused from the directory (read once) before any store is opened; a scope with no store open or on disk is refused as the Cloudflare host's empty object is. A vertical on this host used to answer these two routes `501` (the host had no read); it now answers the size. The `501` was the "cannot read" answer the client already treats as unsupported (`StorageReadUnsupported`), and nothing pins it for a host that can.
  - contract-tests: `sizeReadsContractSuite`, run against both adapters: a reaped scope, an id nothing provisioned, and a scope reaped between a listing and its read.
  - control-plane-api: `isScopeNotHeld`, which recognises that 409, and `notHeldIsBenign`, the one rule for what to do with it: benign only when the directory, read now, says the scope is `reaped`, `archived` or absent (listed, then reaped). Every other status (`provisioning`, `active`, `suspended`, `archiving`) holds a store, so "not held" there stays an error, and a directory read that fails stays an error rather than a skip. The storage gauge skips on benign; the on-demand storage page reads 0, so that tenant's page can still be `complete`.

  On Cloudflare a read is still addressed to the scope's object, which is constructed if it does not exist, so a refused read can leave an empty object (no receipt, no rows) that the next refusal finds the same. No wire contract changes: the routes take the same query and answer the same bytes. The only new answer is a `409` where a size used to be read from an empty store.

- ee05879: Connectors can now move a file into an attachment without holding it in memory (#2498): memory stays bounded whatever the file's size. A streamed body is bounded by an idle window rather than a total deadline (#2518): a transfer that keeps flowing can outlast `timeoutMs` if it finishes within `STREAM_MAX_DURATION_MS` (10 minutes), and one that stalls (30 s without a byte, or a source that makes no progress) errors the stream, and the upload lands no object and no row. Every byte seam on the way in also takes a `SizedByteStream`, which is a stream plus the length its producer declares:

  - `ConnectorResponse.body` is the provider's response as a stream. It is optional, like `headers`, so a hand-built stand-in keeps compiling. It carries the body decoded: for a response sent with a `Content-Encoding`, `Content-Length` counts the compressed bytes, so take the length from the provider's own record of the file.
  - `ConnectorRequestInit.body` accepts a sized stream. `globalFetch` sends it at its declared length: on workerd as a `FixedLengthStream`, on Node with a `Content-Length` header and `duplex: 'half'`. `fetchLikeOf` turns any runtime `fetch` (a bound global, a service binding, a stand-in) into a `FetchLike` that does the same; `globalFetch` is built from it, and both hosts and `runPlatformSweep` pass the `fetch` they are given through it, so a sized body never reaches a runtime `fetch` as `"[object Object]"`.
  - `AttachmentUploadInput.body` and `TenantBlobStore.put` accept a sized stream. The bytes reach the blob store as they are read. Their sha256 and size are taken on the way through, with workerd's `DigestStream` or Node's `createHash`. The row is still written after the object, and a refusal still deletes the object. A stream that carries a different number of bytes than it declared lands nothing.
  - A streamed connector upload into a hosted vertical goes to the new `POST /internal/connector-attachment-stream`. The body is the request stream and the metadata travels in `x-substrat-attachment-meta`. It sits behind the same gate as the other `/internal/connector-*` routes. A buffered upload still uses the multipart route, so older deployments keep working. A streamed upload to a deployment that predates the route is refused with a 501 that says to re-push it.

  Buffered callers are unchanged. Reading an attachment back out as a stream is not part of this change.

- 9112dd6: A streamed connector response body now times out on idleness, not on total transfer time (#2518). A connection's `fetch` used to hold one `timeoutMs` deadline (default 30 s) over the whole exchange, so a streamed provider file had to arrive in full within it however fast its bytes were flowing, and a large file on a slow link could never land. Now `timeoutMs` bounds the call up to the response headers and any buffered read (`text()`, `json()`, `arrayBuffer()`), as before. Once the body is read as a stream (looking at `body`, or taking it and never reading, releases nothing) that deadline hands over to two limits: the stream errors when the provider sends no byte for `STREAM_IDLE_TIMEOUT_MS` (30 s; an empty chunk is not a byte, and a source that makes no progress, a thousand empty chunks in a row, errors the stream too), and 10 minutes after its first read (`STREAM_MAX_DURATION_MS`) however steadily it flows. A transfer that keeps flowing can outlast `timeoutMs`, but only if it finishes within `STREAM_MAX_DURATION_MS` (10 minutes); a stalled one (idle window or empty-read bound) or one still running at the cap errors with the same `TimeoutError`, the connection is released, and an upload reading it lands no object and no row.

  The kernel exports `deadlineFetch(fetch, timeoutMs, { idleMs, maxStreamMs })` and the two constants. Both hosts wrap the connection `fetch` in it, and take an optional `streamIdleTimeoutMs` so a test can use a short window. The Scrive, Fortnox, Planima and Microsoft 365 connectors use it for their own timed `fetch` in place of `AbortSignal.timeout`.

- 78a0c96: A streamed attachment upload is checked and bounded before it is read, not after it has landed (#2516):

  - **Write gate first.** A streamed `AttachmentUploadInput.body` asks the target's write permission before the first byte is read, on both adapters (the Durable Object host through a new `attachmentCheckWriteReply` verb on the scope). A connection or principal that may not write stores no object and the stream is not pulled. The row's own check still runs when it is written, and a buffered body is unchanged: it is already in memory.
  - **A size bound.** `CONNECTOR_ATTACHMENT_STREAM_MAX_BYTES` (95 MiB) is the most one streamed connector upload may declare. `POST /internal/connector-attachment-stream` refuses a larger declared size with a `413` before it reads the body, and the platform's client refuses it before sending. The bytes are held to the declared size while they flow, so the declaration is the bound on all of them.
  - **A metadata bound on both routes.** `CONNECTOR_ATTACHMENT_META_MAX_BYTES` (8 KiB once encoded) now also applies to the multipart route, whose `meta` field was unbounded; both routes, and the client, refuse more with the same `400` and the same sentence (`connectorAttachmentMetaRefusal`), instead of a server's bare `431` on the stream route.

  Rollout: a scope DO deployed before this change has no `attachmentCheckWriteReply`. A streamed upload to it fails closed with a retryable `unavailable` (503) saying to redeploy, never an unchecked read, until the vertical is re-pushed. The bound is under the lowest plan's Workers request-body limit of 100 MB decimal.

  A multipart upload whose metadata is over 8 KiB, which the route accepted until now, is refused.

- 09c081a: Who owned a vertical, and when (#2501). `verticals.owner_tenant` says who owns a slug now; a slug deleted and registered again left no trace of its first owner outside the admin log. The directory now keeps each registration as a period, so a past period bills the builder who owned the vertical then.

  - contracts: `verticalOwnerPeriod` and `verticalOwnersReading`.
  - kernel: `VERTICAL_OWNERS_DDL` (`_substrat_vertical_owners`, at most one open period per slug), `VERTICAL_OWNERS_BACKFILL` (a period from `created_at` for every vertical with none, run on each start and inside a directory restore, which also closes an open period whose slug has no `verticals` row and refuses a dump with two open periods of one slug), `verticalOwnerNow` (the one clock every period stamp is read on), `openVerticalOwnerRow`, `closeVerticalOwnerRow`, `listVerticalOwnerRows`, and the optional `HostAdmin.listVerticalOwners`, access-logged.
  - adapter-sqlite, adapter-cloudflare: a period opens in the transaction that inserts a `verticals` row and closes in the one that deletes it, and the backfill runs at start. contract-tests holds both adapters to it, a restore from a dump without the history included.
  - control-plane-api: the staff-only `GET /verticals/:slug/owners`, served for a deleted slug too, and `readVerticalOwners` on the staff client.

  The history is kept for good: it is not governed by `BILLING_ROLLUP_RETENTION_MONTHS`, and nothing prunes it. A tenant reap keeps the periods that tenant owned, as it keeps the tenant's tombstone: a period names a tenant id, never a person. A horizon for it later would be an additive change.

- ecbed6e: An empty vertical slug was accepted at provisioning and then failed to parse when scopes were listed, and so were an empty kind and an empty name. Provisioning now takes the vertical a caller names in the registry's grammar (`verticalSlug`: lowercase letters, digits and hyphens, optionally prefixed by an owner slug and one `/`) and refuses anything else, an empty or whitespace-only string included; it refuses an empty or whitespace-only `kind` or `name` too, which used to be stored as given (an absent one still takes its default, and a value is stored as sent, not trimmed). Each refusal is `validation_failed` naming its field. The rules are held in `resolveScopeRecord`, which both adapters' `provisionScope` call, and at the edges that feed it: the `POST /scopes` body, the tenant-provisioner payload (`provisionTenantPayload.instance.vertical` and `.name`) and the sibling payload (`provisionSiblingPayload.name`). One new contracts schema, `scopeText`, is the kind and name rule in every one of those places. A null or absent vertical still means no vertical.

  A copy is not a caller naming a vertical: `ProvisionScopeInput.verticalSource` is `'input'` by default, and `'copy'` on the paths that re-provision with an existing scope's own stored vertical (a snapshot, in both adapters' `snapshotScope` and the snapshot route, and a sibling scope). A copy takes that stored value as the directory reads it (non-empty), so a scope stored before the grammar was held here, with a vertical such as `Todo`, is still snapshotted and given siblings as before. No request body carries `verticalSource`.

  A `provision-tenant` or `provision-sibling` platform request whose input cannot be provisioned is now settled `failed` at once, attributed `validation_failed`, instead of being retried each pass up to the attempt ceiling: a payload that does not parse (the fields named; both payloads now also name their `owner` as a principal id), and an input the provisioning would refuse. Each handler checks its whole input in one step before it writes anything (for `provision-tenant` the tenant and scope ids, the tenant it would create and the scope it would provision, after its capability check; for `provision-sibling` its scope id, slug and name), so such a request creates no tenant, grants nothing and leaves no scope row. Only that check's refusal is terminal: once a handler has begun writing, a throw is classified as before (a vertical's refusal transient, anything else pending), so the next pass finishes what was started.

  One directory row that does not read as a scope no longer stops a `runPlatformSweep` pass. `HostAdmin.listScopesReadable` is a new optional read that answers `listScopes`'s rows, except that a row which does not parse is returned in `unreadable` by its ids and the names of the fields that failed. Both adapters implement it through the kernel's new `readableScopes`. The sweep reads the directory through it, steps over such a row in every phase (the connector landing step and the router-kicked cross-vertical run included), and names it once per pass in `errors` as `scope-row` (at most twenty, then one line saying there are more). `listScopes` itself is unchanged and stays strict, and so does the default tenant reap, which clears the tenant's directory afterwards. An archived scope whose row does not read is therefore stepped over by the archived-scope reap and stays archived, named once per pass, until its row is corrected. `reconcilePendingHostnames` reads the dead scopes the same way: such a row still counts as dead, its hostnames are orphaned, and it is named in the result's `unreadableScopes` with its tenant, at most `UNREADABLE_SCOPE_ROWS_NAMED` (the sweep's cap, now exported) with the rest counted in `unreadableScopesUnnamed`. `unreadableScopeRowContractSuite` and `storedVerticalCopyContractSuite` hold both adapters to this.

- d5f2f9a: `HostAdmin.listWireAuth`, the read of the wire-signing capability records (RFC wire-signing §7), is bounded and confined before any reader exists. A read is always one page: `limit` is required, from 1 to `LIST_PAGE_MAX`, and one past it is refused rather than clamped. It names its reach, with no default: one tenant's verticals (`{ tenantId }`, the verticals that tenant owns now) or the whole fleet (`{ fleet: true }`). A record whose vertical no tenant owns, or that the registry does not know, is reached by the fleet alone, and a tenant reach follows the vertical's current owner, resolved when the read runs (apart from a whole-directory restore, which replaces owners and records together, an owner changes only by deleting the vertical, which removes its records, and registering it again). `verticalSlug` and `cursor` are 1 to `WIRE_AUTH_FILTER_TEXT_MAX` (256) characters, and no other key is taken. Anything else is `validation_failed`, judged by the new `assertWireAuthFilter` before the read, and on Cloudflare before the call into the directory's object, so a refused read keeps its code and logs no access. It returns a new filter built from the judged fields alone, with the reach first, and that is what crosses the RPC and is logged. A tenant's read is logged against that tenant (`wireAuthAccessTarget`), a fleet read against none. `@substrat-run/contract-tests` holds both adapters to it.
- bc629db: The control plane's uploads can give a deployed vertical what its entry needs to verify a signed envelope (RFC wire-signing, step 2, the uploader). Both uploads, a version's push and the in-place serve a promote does, give the script they go to the router's and the control plane's public key lists, its own name and the state `dual`, as plain configuration each upload rewrites, but only the deployments the control plane's new `WIRE_KEYS_ROLLOUT` setting names: none while it is unset or `off`, one vertical's as a canary (`canary:<vertical>`), or every one (`fleet`). A setting it cannot read gives none and says why in the error log. The lists are checked before they are given, by the function the entry loads them with, and lists it would refuse are not given; the log names the problem, never a key. No upload gives a state other than `dual`. Unset, every upload is exactly what it was before.

  Every upload also records what it gave, or why it gave nothing: the capability record a readiness report will read (RFC §7). `@substrat-run/contracts` gains `wireUploadSettings` and `WIRE_UPLOAD_STATE` on its `wire-signing` subpath, and the `wireAuthRecord` and `deploymentWireAuth` schemas and the `recordWireAuth` admin action. `@substrat-run/kernel` gains the optional `HostAdmin.recordWireAuth` (audited) and `listWireAuth` (access-logged, a page at a time by script name with the `ListPage` convention), with the directory table both adapters build (`DEPLOYMENT_WIRE_AUTH_DDL`); a vertical's records are removed with it. Both adapters implement them, and `@substrat-run/contract-tests` holds them to one contract, including a refused write or admin row rolling the record back. `@substrat-run/control-plane-api`'s `createControlPlaneApi` takes the settings as `wireUpload`.

### Patch Changes

- ab4cc69: A scope's applied-migrations list is no longer cut off at 100 rows (#2553). `scopeAppliedMigrations` answered with the newest 100 and said nothing about the rest, so a scope carrying more migrations than that showed an incomplete schema history, and a test fixture that pushed the shared scope past the cap broke the case reading `appliedAt` back. Both adapters now return every row, newest first, and migrations stamped in the same millisecond read in the reverse of the order they ran in (the tie-break is the journal's insertion order, not `module_id, version`). The contract suite gains `manyMigrationsContractSuite` and a fixture module (`manyMigrationsMod`) whose 120 migrations exceed the old cap on their own, so every scope in the kit now reads back more than 100 rows, plus `overCapMigrationsContractSuite` and `overCapMigrationsMod` (260 migrations, registered by that suite alone) for a host that can carry it.
- 361136b: A confined caller (a tenant credential or a builder) no longer reads what an upstream, a store or a deployment answered when a failure reached installs that may not be its own (#2540). It sees only its own scopes and no upstream text; staff keep the text.

  - **The answers.** These say that the step failed and carry a `reference`:

    - a prod promote's failed in-place serve (`502`, whose `detail` is now the fixed sentence), its store backfill (`storeBackfill.error`) and an export-break listing that could not be read (`exportBreaksUnavailable`);
    - a refusal to judge whom a promote or bind breaks (`503`), on every route that reaches it, the promote and `GET …/promote-impact` among them. The kernel's sentence names the app it could not read and that read's error, so the API answers it itself (`isExportBreakUnjudged`, new in the kernel);
    - on `POST /tenants/:tenantId/scopes/:scopeId/provision`, which a builder may call on any install of its own vertical, `storeError`, and a failed reconcile's answer for another tenant's install. A builder repairing its own tenant's install still reads the vertical's own answer, and a reconcile refusal (4xx) of another tenant's install is answered with the sentence and logged without filing a failure, as the 5xx backstop leaves a 4xx unfiled.

    Staff are answered the text, with the reference beside it.

  - **Where the text goes.** To the `control-plane.unhandled` log line, with the request's method, path, vertical, version, tenant and scope, and to an ops-failure row with no tenant on it, so it never appears in a tenant's `GET /ops-failures`. Both carry the reference, which is always the platform's own. An upstream trace handle the text carries (`reference = <id>`, at most 64 characters) is kept only on the row with no tenant, at the start of its text, as `[upstream reference = <id>]`, so a bounded row keeps it. Any spelling of that marker in the text is neutralised first, and is never read as the handle, so only a genuine `reference = <id>` makes one. These are `withUpstreamReference`, `upstreamHandleIn`, `upstreamReferenceMarker` and `upstreamReferenceOf`, new in contracts. The same holds for every row the API files under a tenant, the backstop's included: its reference is the platform's own, and a handle in its text goes on a staff row beside it, under that reference. A row whose text the caller was answered in full still says what it said; staff, and no longer the tenant, find it by the upstream id. The one exception is a failed upload of a builder's own bundle (`deploy.upload`), which answers the builder the upload's text verbatim: its row keeps the upstream handle as its reference, so the builder still finds it by the handle the CLI printed (#559). Staff's `GET /ops-failures?reference=` finds both rows of the pair by either id (`OpsFailureFilter.referenceInText`, new in the kernel). `opsFailureReferenceWhere` is the one narrowing both adapters run, and it reads the marker only at the start of the text. A confined caller's search stays exact. The console's support-ticket copy offers Cloudflare's id when a row names one.
  - **Rows a tenant reads back.** An ops-failure row attributed to a tenant says what the request was answered, whoever made it, staff included. That is only as clean as the answer, which is why the answers above changed. When the failure's own text differs, the API writes one failure with a `detail` (`OpsFailureInput.detail`, new in the kernel). Both adapters write it as the tenant's row plus a row with no tenant carrying the text, under one reference, and count it once: the issue's sample is the text, owned as the platform's, as the row it copies is, so a subject erasure reaches it on an id match. This covers the 5xx backstop's row and the rows of every answer above. The staff failure digest lists such a pair once, as its text, under its tenant. The console's failure view links a tenant's row to every row with its reference.

- 581a697: Three writers below the API now file a tenant's ops-failure row the way the API does (#2554, after #2540): the tenant's row says what happened, with the platform's own reference, and the failure's text goes to a row with no tenant under the same reference, which only staff read.

  - **A lifecycle delivery that did not land** (`scope.lifecycle`, `deliver`). The tenant's row says that the lifecycle did not reach the deployment serving the scope and that the heal sweep will deliver it again. The deployment's or runtime's error text is on staff's row only. The `foreign-epoch` row is unchanged: its text is the platform's own and names only epochs.
  - **An intent the platform drain gave up on, or settled `failed`** (`intent.<kind>`, `attempt-ceiling` and `terminal`). The tenant's row reads `platform intent <id> failed (reference …)` or `… gave up after <n> drain attempts (reference …)`, and the handler's error is on staff's row.
  - **A copy-ledger backfill row whose store read threw** (`scope.copy-backfill`, `unresolved`). The tenant's row gives the reason without the throw. Staff's backfill page is unchanged.

  `withheldOpsFailure`, new in the kernel, builds that input for every writer, the API's routes included. Subject erasure follows the drain's pair: a failure about an intent the erasure tombstoned is redacted on the tenant's row, on staff's row of the same scope, and on the issue sample it became, even when staff's text begins with an upstream reference marker.

- 2519c08: Commit HostAdmin's tenant writes (create, status, name, reap) and vertical writes (register, publish, listing, publish request, install block, tenant-provisioner and email-sender grants, delete, admit, reject, promote, serving state) with their admin audit rows in one directory transaction. If the audit insert fails, the prior state remains for a retry; if the write fails, no audit row is left. Audit row fields are unchanged. One ordering change: a promote's own `promoteVersion` row now commits with the channel move, so it is written before the `bindScopeVersion` rows of the scopes a private promote rebinds, not after them. A Cloudflare tenant reap now clears the tenant's directory rows in the same transaction as the status change. The other HostAdmin writes (roles and grants, hostnames, entitlements, connections, scope-level writes and the rest) still record their audit row as a separate step.
- 26db572: A purge pass no longer fails the entities its scope's pending-request cap turns away once the pass is past its first entity (#2506). A pass takes up to 50 entities, and a scope holds at most `MAX_PENDING_PLATFORM_REQUESTS` (32) pending platform requests, so a purge operation enqueuing one request per entity used to fail from the 33rd. `ctx.requestPlatform` still refuses a full queue with a plain `Error` and the message it always had, but the kernel now knows which `Error` it threw, and `runPurgePass` defers that purge rather than failing it: the batch stops, and the lap resumes at that entity on the next pass. A refusal at the first entity of a pass is an ordinary failure, as before, and so is every refusal after it in that pass (those entities stay in the bin and are retried on the next lap), so a purge that can never fit cannot hold the head of the walk. Additive only: `assertPlatformRequestRoom` is a new export, and `PurgeDue` gains an optional `keys`, used only when parallel to `ids`.
- 5554dad: A purge schedule whose first entity is refused only because purges run earlier in the same scheduled sweep filled the scope's pending-request cap now retries on the next sweep instead of waiting its whole cadence (#2517). Nothing drains a scope between its schedules within a sweep, across modules too, so that refusal came from the sweep's own queue, yet it was recorded as a failed run. The pass now tries nothing, leaves the lap as it was and keeps the schedule due. Its run is reported as deferred: counted in the new `ScheduleRunReport.deferred` and the sweep reports' `schedules.deferred`, and as `skipped`, never `fired`. Only purges count: a queue filled by an ordinary schedule, or by any other traffic, still fails the first entity as before, so a head is deferred only while the purges ahead of it keep committing requests, and one that can never fit fails on the first sweep where they do not. Additive only: `runDueSchedules` takes an optional fourth argument (`ScheduleTick`, the earlier modules' `purgeRequests`), which both sweepers now pass, the report carries `purgeRequests`, and the Durable Object's `runPurgeSweep` takes an optional trailing argument that an older scope ignores, failing such a head as before.
- 279f8e8: A purge-horizon schedule's run now reports the platform requests its purges enqueued, on the Durable Object adapter as it already did on the SQLite one (#2440). `PurgePass` gains an optional `platformRequests`; the scope sums what each committed purge enqueued, so the sweep that ran the schedule can drain the scope in the same pass rather than leaving those requests a sweep interval.
- c304fbd: A reap keeps the storage days of the scope it reaps (#2515). The storage gauge used to delete a reaped scope's day rows at reap, so the month it was reaped in lost the bytes it held before the invoice for that month could be cut. Now the reap deletes only the scope's attempt row; its day rows stay, and the scope's tombstone row is what admits them. `listScopeStorage` history (anything but `latest`) reads the database days (the scope-store day rows are kept too, for a future store history read), the current gauge, the attempts and the meters still describe live storage only, and the existing thirteen-month retention ends them. A deleted fork and a reaped tenant still forget everything. kernel adds `retireScopeStorage` beside `forgetScopeStorage`. No table or column changes.
- Updated dependencies [8e8af88]
- Updated dependencies [f0b5904]
- Updated dependencies [763957c]
- Updated dependencies [361136b]
- Updated dependencies [581a697]
- Updated dependencies [dc3b911]
- Updated dependencies [a283098]
- Updated dependencies [95bdb79]
- Updated dependencies [26db572]
- Updated dependencies [5554dad]
- Updated dependencies [279f8e8]
- Updated dependencies [c304fbd]
- Updated dependencies [69868f3]
- Updated dependencies [5147141]
- Updated dependencies [a06e284]
- Updated dependencies [ee05879]
- Updated dependencies [9112dd6]
- Updated dependencies [78a0c96]
- Updated dependencies [09c081a]
- Updated dependencies [ecbed6e]
- Updated dependencies [d5f2f9a]
- Updated dependencies [bc36021]
- Updated dependencies [286f3b4]
- Updated dependencies [5f75359]
- Updated dependencies [bc629db]
  - @substrat-run/contracts@0.160.0
  - @substrat-run/kernel@0.160.0

## 0.159.0

### Patch Changes

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0
  - @substrat-run/kernel@0.159.0

## 0.158.0

### Patch Changes

- @substrat-run/contracts@0.158.0
- @substrat-run/kernel@0.158.0

## 0.157.0

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0
  - @substrat-run/kernel@0.157.0

## 0.156.0

### Minor Changes

- 8bbf7e9: A preview whose data takes more than one page to copy now copies in the background, so `substrat preview create` no longer has to fit the whole copy into one request (#2450, step 2).

  - **Lease renewal.** `HostAdmin.renewScopeScriptCopy` renews every entry of a copy move's lease at once, or none. It only acts while each entry is still pending, unclaimed and inside its lease, which is exactly what a confirming bind requires, so a lease a sweep could be acting on is never revived. Both adapters run the same `COPY_MOVE_RENEW_SQL`.
  - **Resumable copy.** `transferScope` is now `beginTransfer` plus `transferStep` over a JSON `TransferState`, so a copy can stop and resume in another request or isolate. The in-request path runs the same steps to the end, unchanged. Each paged call (`exportScopePage`, `stageScopePage`, `discardStagedScope`) runs under a 60 s deadline (`PAGE_CALL_DEADLINE_MS`), and one that stalls is aborted and answered `504`.
  - **The job.** `advanceCopyJob` is one step of a background copy:

    - it renews the lease;
    - it moves pages for a bounded time;
    - a refusal fails the job, a transient fault backs off and retries, and a job past six hours fails (one whose steps stopped, its last step more than a lease old, is failed by the next call that reads it, `copyJobAt`);
    - a job that fails discards its stage, and its record keeps naming it;
    - a copy torn part way is staged again, even when it now fits one page;
    - the step, and the wait before a retry, each stay inside a quarter of the move's lease.

    `defineCopyJobDO` (adapter-cloudflare) runs those steps one per alarm and keeps a finished job for the route to read. A cancel or forget that lands during a step stops it (`CopyJobStep.stopped`: no further page, no new stage) and waits for it before it acts. Its `claim` hands a done job to one caller at a time, and `threwRetryMs` sets the wait after a step that threw. An object of the class under another name keeps a mark instead (`markNewest`: the newest order it was given while held, dropped by alarm once its hold runs out). `memoryCopyJobs` is the same, in memory, for tests.

  - **The preview route.** With the new `copyJobs` option and a caller that sends `async: true`, `POST /verticals/:slug/previews` copies the first page in the request.
    - A fork or carry that needs more answers `202` with its progress and `Retry-After`, and the same call, repeated, finishes the preview once the job is done. Only the call that claims the done job finishes it; another call answers `202` meanwhile. The preview's deadline (`ttlHours`) counts from the latest call, as every create's does: the calls during a copy keep it alive, and the finish applies it again. A carry's finish keeps the job until its bind is over, and a finish that fails, however it fails, settles the job's move and discards the stage it would have loaded. A fork, like a carry, refuses (`412`) a source that was carried to another script and wiped while it was read.
    - A refresh, a delete or a newer push stops a job still copying and settles its move. A newer push waits for a claimed job to be finished. A refresh is held to the same rule as any create: it never stops a newer push's live copy.
    - A call that follows a `202` naming its own version sends `poll: true`. A poll continues that copy and never starts one: it answers `202` while the copy runs, finishes it once it is done, answers the preview again if it already serves the poll's version, and otherwise refuses with `409` (the copy failed, a newer push or a refresh replaced it, or the preview was deleted). Only a new create starts a copy over.
    - Of two pushes to one preview, the newer is the one the registry recorded later, whatever its id. A create for an older version is refused (`409`, superseded) while a newer push's job is copying or being finished, and for 15 minutes after that push's last call, a poll included (`CopyJobs.markNewest`, kept per preview tag), so an older push never reaps or forks while a newer one replaces its copy. A newer push's job that failed, was cancelled or was left unfinished past its lease holds nothing off. After that, an older version is taken like any other create.
    - A copy's failure is answered with the status a refusal had, and with `409` naming the fault when the copy met a 5xx (its deadline, an end it could not reach, a load or a bind that failed while the job was finished): never a status a client retries as a gateway's. The fault still lands an ops-failure row.
    - A caller that does not send `async` is answered in its request as before. While a job copies, that caller gets a `409` saying the copy is in progress. On a host that runs copy jobs it is held to the same version rules as any create: a version older than a newer push's is superseded (within the hold, or while that push's copy runs), and an unknown version is refused `404`.
  - **The CLI.** `substrat preview create` sends `async: true`, prints the copy's progress while it waits (up to six hours), and sends `--refresh` on its first call only. It sends `poll: true` after a `202` naming its own version. A poll that fails as a gateway or the network fails, or with a `500` that names no reason (the platform's generic internal error, Cloudflare's redacted fault), is polled again, up to ten in a row; a refusal ends the wait with its reason.

  The hosted control plane binds the job object as `COPY_JOBS` (class `ScopeCopyJobDO`, wrangler migration `v4`). A rebind or adopt of a live scope still copies in its request.

- c5052f9: Persist a role definition's holder in both directories and the scope permission projection. Newly defined roles record `person` when omitted from the declaration; legacy rows keep the prior runtime decision until redefined. The platform role door now distinguishes an explicitly person-held role from a system-held role when all its keys are reserved.

  A role made only of reserved keys must declare `holder: 'system'`, or the platform door refuses it; roles defined before the migration are unaffected until redefined.

- 55a4dae: Keep a preview deadline alive during a background copy only while every entry of the same move is pending, unclaimed, inside its lease, and the deadline still matches the poll's read. Overlapping polls now produce one expiry update and audit entry, and a delayed poll cannot renew a failed fork after its move is settled. Add the required HostAdmin method for hosts implementing this conditional update.

### Patch Changes

- c368f6e: Commit scope expiry changes, version binds (including private promotion rebinds), serving-reference moves, provision receipts, and preview copy keep-alives with their admin audit rows in one directory transaction. If the audit insert fails, the directory state remains available for a retry.
- b9c526f: Keep a destination's single staged copy owned by the first carry until it finishes or expires. A concurrent carry of the same preview version receives the running copy's progress, or a retryable refusal while that copy starts. Discard names only its own stage, and a stage left after the copy's deadline and leases can be reclaimed.
- 741fb2e: Kick the existing per-scope platform drain after a hosted scope sweeper pass enqueues platform requests. Coalesce schedules to one best-effort kick per scope per pass; the periodic sweep remains the backstop.
- Updated dependencies [8bbf7e9]
- Updated dependencies [c5052f9]
- Updated dependencies [55a4dae]
- Updated dependencies [1344288]
  - @substrat-run/kernel@0.156.0
  - @substrat-run/contracts@0.156.0

## 0.155.0

### Minor Changes

- 6933146: A vertical can now declare how a provider's connections land in it: `connections: [{ provider, operation, permission, options? }]` in a module manifest. The declaration is part of the permission registry, so `PERMISSIONS.md` renders it and the permission digest moves with it. On each connector pass the platform grants every live connection of the provider the declared key on each primary, active install, and binds it through the connector's own checked bind. It writes only what is missing or different. Connections created by Connect, a connect link or the dashboard door now land with no operator step.

  A connector sweep's row now reports what happened instead of `ok` whenever the sweeper returned: `skipped` when the connection has no binding, and `failed`, naming each scope, when a scope could not be landed in or a declared landing could not be granted or bound.

  Fortnox sweeps open the bound company's own connection. A Fortnox binding records the connection's `externalAccountRef`, so a bureau with several companies connected to one vertical no longer fails every company's sweep with "multiple live 'fortnox' connections". The probe and credential summary open the named company too.

### Patch Changes

- 10b7e03: Fixes to the same-pass second drain (#2431):

  - **No intent is tried twice in one pass.** `drainPlatformRequestsFn` now takes options. The sweep always passes them, and on the second drain of a scope it passes `skip`: the ids the first drain reported as `attempted`. `drainScopePlatformRequests` takes the same two as options. It leaves skipped intents alone, so they are neither run nor settled, and it fills `attempted` with the ids it dispatches. Before, an intent a first drain left pending was tried again by the second drain, spending two of its 100 attempts in one pass. `attempted` is required in what a `drainPlatformRequestsFn` returns (`[]` when it tried nothing), so a fn that leaves it out fails to compile instead of having its intents tried twice.
  - **Totals count each intent once.** A second drain now reports only new intents, so its `drained`, `done`, `failed` and `pending` add to the first drain's. Only `unsettleable`, which every listing reports in full, is replaced.
  - **`unreachable` again counts scopes no drain reached.** A second drain that reached no deployment changes no count. It lands in `errors`, saying that what the schedules enqueued waits for the next pass. `tallyPlatformDrain` is the one place a drain's answer is read, and it filters the per-scope unsettleable list only for a second drain.
  - **Purge-horizon runs report their requests.** On Cloudflare, they report the deliveries their events route to the platform, as an invoke's tail does. On the node host, they report what each purge enqueued.
  - **The supplied scope sweeper is quiet on routine passes.** It again logs only a pass that failed. A pass whose schedules merely enqueued platform requests is routine, and its count stays in the pass report.

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
- Updated dependencies [10b7e03]
  - @substrat-run/contracts@0.155.0
  - @substrat-run/kernel@0.155.0

## 0.154.0

### Minor Changes

- bf18880: A scope's data now moves between scripts a page at a time, so `preview create` and a carry onto another version no longer fail once a scope passes 32 MiB (#2450). Before this, the whole scope crossed a Durable Object RPC (32 MiB per message) and two isolates (128 MB each) as one value.

  - **Source.** `exportDumpPage` reads the dump in pages of about 4 MiB (`SCOPE_DUMP_PAGE_MAX_BYTES`):

    - each table in rowid order, in batches;
    - every table in some page, empty or not, so its schema always travels.

    Each page is read in one turn. The pages carry the store's write revision, and the copy is started again when it moves between pages. After three attempts it is refused with a 409 and nothing is moved.

  - **Destination.** `stageDumpPage` keeps the pages in the store's own `_substrat_stage*` tables:

    - untyped, so every cell is kept as it arrived;
    - the load stamp and the write revision a carry fences on do not move.

    `commitStagedDumpChecked` then runs the same load `importDump` runs, in one transaction with the same fences and refusals, reading the rows from the stage a batch at a time. No dump carries the stage tables, and a load's drops leave them alone.

  - **Vertical routes.** `vertical-host` answers `/internal/export-page`, `/internal/stage`, `/internal/restore-staged` and `/internal/stage/discard`. A host without the methods answers 501.
  - **Control plane.** `transferScope` drives the copy for every carry, for adopt-onto-serving, and for the preview fork. A fork reads unstamped, so it writes nothing into its source. These still move whole, exactly as before:
    - a scope that fits in one page;
    - a source that predates the paged verbs;
    - a destination that predates them. Only this case keeps the old ceiling: the pages are merged into one dump in memory.
  - `contracts` adds `scopeDumpPage` and `mergeDumpPages`; `kernel` adds `loadDropsRowsOf`.

  Not yet: moving the copy out of the request into a durable job, and a copy that stays exact on a busy scope at GB scale (#2450, steps 2 and 3).

- 34c4455: A scope host's person-facing role doors, its raw grant and connection grant doors and its reconcile of declared entity-grant shapes refuse a key reserved to a system principal, and its platform role doors refuse a role mixing one with other keys (#2430). The platform doors do not yet tell a person from a host principal: they admit a role made only of reserved keys for any principal. A host can also hold its registered modules to the vertical's declared permission surface.

  **Which keys.** The reservations are read off the modules the host registers (`holder: 'system'` on a manifest permission entry), off the modules its declared `permissions` lists, and, at a Cloudflare scope node, off the modules the scope's class registers. A key none of them marks is a person's key, so nothing an older engine declared is refused.

  **The doors and what each refuses.** Every refusal is `forbidden`.

  - **A person's doors** refuse a role carrying a reserved key, even to a caller who holds every key of it. They are `assignScopeRoleBounded`, `changeScopeRoleBounded` (the role moved to) and a membership add. A membership add answers `{ applied: false, reserved }`, which the membership executor records as the refusal. `canAssign` and `ctx.canAssign` give the same answer, and since they are also the bound on taking a role away, a person cannot remove such a role through them either.
  - **A raw grant** of a reserved key to a principal or an org is refused, whoever makes it: `HostAdmin.grant`, `grantToOrg`, `grantEntityShape`, the Cloudflare host's `grantEntityLocal` and `grantEntityShapeLocal`, and `ctx.grant`, including inside `ctx.atomic` and from a system actor.
  - **A connection grant** of a reserved key is refused too, since a connection acts for the external provider that holds its token: `HostAdmin.grantToConnection` against the reservations the host can see (its own modules', and the scope's when the same deployment serves it), before anything is recorded; and the Cloudflare host's `connectorGrantLocal` against the reservations of the scope it serves. A grant the directory already recorded is skipped when `provisionScopeLocal` or `seatScopeLocal` delivers it, never seated, and reported as `skippedConnectionGrants` in their answer, which the vertical host's provision and reconcile routes pass on, and in a `connection-grants-skipped` warn line in the serving deployment's log. The platform does not read that answer field yet, so the warn line is where a skip shows. The provision itself goes on.
  - **A reconcile of declared shapes** (`HostAdmin.reconcileEntityGrantShapes`, and the Cloudflare host's `topUpEntityGrantShapesLocal` and `provisionScopeLocal` with `entityGrants`) refuses, before anything is written, a shape whose `permissions` hold a reserved key: it would give the key to every holder of the shape, and record it as what a binding link grants. A reserved key a shape only `retired` is taken back, and passes.
  - **The platform's doors**, `HostAdmin.assignRole` and the Cloudflare host's `assignScopeRole`, refuse a role mixing a reserved key with other keys. They admit a role made only of reserved keys, the shape a role declared `holder: 'system'` has (K-55). `assignScopeRole` judges the role as the scope's checks read it: the tenant its provisioning receipt names, or, on a scope from before receipts, each tenant its role rows name. A receipt-less scope with no role row whose checks read the control plane is refused, since the tenant a check would expand cannot be known.

  **What the platform's doors cannot tell.** A stored role does not record its holder, and these doors do not know whether the assignee is a person. So a role made only of reserved keys is admitted for any principal. Two roles assigned there can give one principal reserved and person keys together.

  **What is never checked.**

  - Nothing already held is revoked.
  - Not checked yet:
    - a role or grant a host seats or composes itself;
    - a role definition widened after it was assigned;
    - a role or grant conferred on a host that registers no modules;
    - on a shared control plane, the directory record of a connection grant for a scope another deployment serves, and of a tenant-wide one: the plane cannot see that deployment's reservations, so it records the grant, which then confers nothing (the serving deployment refuses it at delivery and skips it at every re-seat) but stays listed until revoked;
    - grants and shape bindings recorded before these checks existed, or before the key was reserved, and what reaches a person through them later (such as an org membership or a binding link), including what an older build of a vertical seats again after a rollback.

  **Declaring the surface.**

  - `SqliteScopeHost` and `CloudflareScopeHost` take a new option, `permissions`. `defineScopeDO` takes it as a third argument, `{ permissions }`.
  - The value is the vertical's `definePermissions(...)`. Given, a module its `modules` leaves out is refused at registration (on the ScopeDO, when the class is defined), and what the listed manifests reserve joins what the registered ones do.
  - Omitted, nothing is compared.

  **New exports.**

  - From the kernel: `reservedRoleRefusal`, `reservedGrantRefusal`, `reservedShapeRefusal`, `noteReservedKeys` and `assertModuleDeclared`.
  - From contract-tests: `reservedRoleContractSuite`, which both adapters run.

  **Test kit.** The engine test kit's `as(...)` / `mintPrincipal(...)` gives a principal its reserved keys through a role made only of them, declared `holder: 'system'`, and the rest through a person's role. A test asking for both still gets exactly that set.

### Patch Changes

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0
  - @substrat-run/kernel@0.154.0

## 0.153.0

### Patch Changes

- 1a064a0: A scheduled pass now reports the platform requests its schedules enqueued, and a sweep that drains platform requests drains that scope again in the same pass, so a scheduled send goes out in seconds instead of waiting for the next sweep (#2431).

  - `ScheduleRunReport` gains an optional `platformRequests`, which both adapters fill. It is exactly what `onPlatformRequests` reports for each fire's invoke:

    - the `ctx.requestPlatform` calls the operation itself committed;
    - on Cloudflare, also the connector deliveries its tail routed to the platform.

    It does not count:

    - requests a consumer makes in the operation's tail;
    - requests of a fire whose invoke threw after the operation committed;
    - a purge horizon's runs.

    Whatever it does not count waits for the next drain, as before. The field is absent when the count is zero.

  - `runPlatformSweep` drains a scope once more, right after its schedules, when they report requests and `drainPlatformRequestsFn` is set. It does so once per scope, only for a scope the drain phase reached, and never fires a schedule from it. The drain before the schedules stays where it was, so a schedule still finds the scope's whole headroom under the 32-request cap.
    - In `platformRequestTotals`, a scope drained twice adds what each drain did, while `pending` and `unsettleable` are its later drain's.
    - A second drain that reaches no deployment, or throws, leaves the first drain's figures standing. It is counted in `unreachable`, or recorded in `errors`, as a first drain would be, so the drain's totals read as a floor.
    - An intent the first drain left pending is tried again by the second.
    - `ScheduleSweepReport` gains an optional `platformRequests` total.
    - No sweep in this repository reaches the second drain yet: the control plane's sweep drains platform requests, but its host runs no schedules. A self-hosted sweep that does both gets it.
  - A hosted vertical's scope sweeper has no channel to the platform's drain, so what its schedules enqueue still waits for the control plane's sweep. Its pass report now counts those requests (`schedules.platformRequests`), and the sweeper the platform supplies to a vertical logs a `scope-sweep` line with the pass's counts when there are any. A vertical gets that sweeper at its next push after the control plane carrying this release is deployed.
  - `SqliteScopeHost.getSystemScope` takes optional stub observers, as `getScope` does.
  - `@substrat-run/contract-tests` adds `schedulePlatformRequestsContractSuite`, which both adapters run.
  - The book's sweep chapter (chapter 9) describes the second drain under the schedule phase.

- Updated dependencies [1a064a0]
  - @substrat-run/kernel@0.153.0
  - @substrat-run/contracts@0.153.0

## 0.152.0

### Patch Changes

- 2a3ddc2: The live-read surface's refusals answer RFC 9457 problem documents (`application/problem+json`) instead of `text/plain`: the coordinator's `426` (not an upgrade) and `501` (orange-to-orange, poll instead), and the scope's `403` (the subscriber may not watch the root), `404`, `426` and the three `500`s a missing or unreadable assertion raises. Every status and the `x-substrat-live` header value are unchanged, and so is the sentence (now `detail`, and `error` beside it) except on the three `500`s: a `500` is the taxonomy's `internal`, which carries no sentence on the wire, so the DO logs it instead. The `101` upgrades are untouched.
- ac38ed5: A ScopeDO now refuses a module list that registers one module id twice, or a module that withdraws an operation it binds itself, with the messages the pure host and the coordinator already give. Both used to start: the duplicate silently replaced the first registration's record, and the self-withdrawal unbound the module's own handler.
- Updated dependencies [482e9b7]
  - @substrat-run/contracts@0.152.0
  - @substrat-run/kernel@0.152.0

## 0.151.0

### Minor Changes

- a00c87a: Both scope hosts now count the `ctx.check` calls each invocation makes. An operation that declares a `permission` and returns without calling `ctx.check` writes a `warn` line through `ctx.log` (template `operation completed without a permission check`, field `finding: 'unchecked-operation'`), stamped with the tenant, scope, operation and invocation like every other line. The invocation itself is unchanged: no error and no rollback. A refused, caught or throwing check counts, and so does one made inside a helper or a kernel verb. Derived handlers, `narrows` walks and modules bound with `undeclaredOperations` are not held to a check. An operation that deliberately checks nothing declares `narrows: { reason, checks: [], unchecked: true }`.

  A node test run can make it a failure by setting the registered `globalThis` flag named by `REFUSE_UNCHECKED_OPERATIONS_KEY`: the operation then throws `UncheckedOperation` after the line and rolls back. The kernel exports `countChecks`, `noteUncheckedCompletion`, `checkHeldOperationsOf`, `UncheckedOperation`, `REFUSE_UNCHECKED_OPERATIONS_KEY`, `UNCHECKED_OPERATION_TEMPLATE` and `UNCHECKED_OPERATION_FINDING`. `@substrat-run/contract-tests` adds `checkTallyContractSuite`, which every adapter runs.

### Patch Changes

- 9c3a275: A `defineScopeDO` class now refuses an operation name that two registrations both bind, with `operation already defined: <name>` when the object starts. The coordinator and the pure host already refused it; the Durable Object let the second registration replace the first without a word. A worker that registers the same module list on its `CloudflareScopeHost` is unaffected, since the coordinator refuses a repeat there already. A worker whose `defineScopeDO` list differs from its coordinator's and repeats a name would now fail at construction, with that message.
- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
- Updated dependencies [a00c87a]
  - @substrat-run/contracts@0.151.0
  - @substrat-run/kernel@0.151.0

## 0.150.0

### Patch Changes

- 57700ea: The orphan-attachment sweep's dry-run-first rule is now held by the scope's own storage, so it holds whoever asks for a pass.

  **What is recorded.** A dry run records the ids it listed (at most 1,000, `ORPHAN_SWEEP_LICENCE_CAP`) in a new spine table, `_substrat_attachment_sweep_licence`, stamped with the host's clock. It writes only when that set differs from the one held, or the one held is older than half the window, so a scope whose orphans stay the same moves no write revision on every pass. A dry run that lists nothing clears the record. A dry run the restore fence holds lists nothing and leaves the record as it was. A destructive pass also takes every licensed id its listing no longer holds out of the record, so a record with nothing left to delete sends the scope back to a dry run instead of holding it until it expires. A destructive pass that cannot bring the record up to date afterwards still returns its report, marked `consumeFailed`; the phase counts it, and the deployment's log line names it.

  **The rule.** A destructive pass is refused with `conflict`, reason `orphan_sweep_unlicensed` (`ORPHAN_SWEEP_UNLICENSED`), unless the scope holds such a record from the last seven days (`ORPHAN_SWEEP_DRY_RUN_WINDOW_MS`). The refusal comes before anything is listed. The pass deletes only ids the record lists, and each id it deletes leaves the record, so one dry run can license several passes that work through a backlog. Every other guard of the pass still applies to each listed id.

  **Loads.** A dump never carries the record, and every restore, carry or fork drops it, so a loaded scope's next pass is a dry run.

  **The control plane's phase.** It keeps its admin-log rule, which still guards deployments pushed before this change. When a scope refuses a destructive pass for want of its own record, the phase dry-runs it in the same visit and counts it in `awaitingDryRun`. `OrphanAttachmentOutcome` gains `{ unlicensed }` for that answer. `OrphanSweepScope` gains `license`, `licensed` and `consume`.

- Updated dependencies [57700ea]
- Updated dependencies [52cc41f]
- Updated dependencies [9024575]
- Updated dependencies [5f77e74]
  - @substrat-run/kernel@0.150.0
  - @substrat-run/contracts@0.150.0

## 0.149.0

### Minor Changes

- eda31d1: A migration you wrote can no longer quietly lose data a scope holds. Before and after each authored migration, inside its transaction, the kernel counts each table's rows and each column's values by storage class. It refuses a migration that leaves a table that held rows gone or shorter, or a column that held values gone, emptier or retyped. Renames and the usual create-copy-drop-rename rebuild are followed; a table that holds nothing may be dropped or reshaped freely. A refusal fails the scope closed like any failed migration, with its data intact. When the loss is intended, declare it on the migration beside its SQL: `moves: { source: target }`, verified by the counts, or `discards: { target: reason }`, with a required reason. Neither changes the migration's digest. The invoicing engine's `0002-split-line-provenance` now declares the provenance it moves. `@substrat-run/adapter-sqlite` exports `SCOPE_SPINE_DDL` for tools that replay migrations outside a host. `tokenizeSql` tokens carry `parts`, a qualified name's parts as SQLite reads them, so `main.n` (a schema and a name) and `"main.n"` (one name holding a dot) are told apart.
- 1df1b93: The promote review now shows what each migration declares it may lose. `substrat push` carries a migration's `moves` and `discards` beside its SQL, the control plane stores them with the version, and the dashboard's promote dialog, the console and `substrat promote` list every move as source → target and every discard with its reason, quoted as the author wrote it. A promote that discards data says how many places before anything else. Everything the review shows from the version (reasons, table and column names, migration ids and their SQL) is plain text with every control, format and bidirectional character made visible as `<U+XXXX>`, so nothing a vertical wrote can drive a terminal or reorder what is read; a long or many-line reason is cut behind "show all", and the count says "at least" when the list is cut. A migration whose SQL is unchanged but whose declarations were edited after it shipped is listed apart as a declarations edit. Declarations join the version's migration digest only when a migration has any, so a version without them keeps the digest it had; adding, removing or rewording one asks for the migration acknowledgement at promote. They still do not change the digest a scope journals for the migration's SQL. A version pushed before this, or a migration declaring nothing, shows none. A discard whose reason is empty once whitespace and invisible characters are removed is refused at the push boundary and by the kernel's data-loss fence alike (the fence used to accept a reason of only zero-width characters), a declaration naming `__proto__` is refused at the push and by the fence (`constructor` and `prototype` stay ordinary table names), a migration id or `version` is shown on one line with a newline or tab in it made visible too, and the CLI leaves the migrations off a push whose declarations it cannot carry, saying why, rather than failing the push.

  The promote dialog, the docs and `substrat promote` no longer say a change to SQL migrations alone goes unrefused: since CLI 0.38.0 the registry refuses it, and only between two versions pushed by an older CLI does the dialog ask on its own.

- 9ae6644: The code that backs a scope store is now called its **driver** (K-53), where it was its kind. This is a clean break with no alias. No driver has been registered yet, so no push could declare a scope store and no store script was ever uploaded. Nothing deployed depends on the old names.

  - **Declaration:** `runtimeNeeds.scopeStores: [{ binding, driver }]`. A declaration that still spells `kind` is refused with `scopeStores[].kind was renamed driver`, by the manifest parser and so by `substrat push`. A scope dump's `stores[].driver` is the same: a dump store that still spells `kind` is refused with the rename named, and a dump with no stores loads unchanged.
  - **Contracts:** `storeKindId` → `storeDriverId`, `STORE_KINDS` → `STORE_DRIVERS`, `STORE_KIND_ID` → `STORE_DRIVER_ID`, `storeKindRegistration` → `storeDriverRegistration` (its field `kind` → `driver`), `StoreKindRelease*` → `StoreDriverRelease*`, `storeKindReleaseDigest` → `storeDriverReleaseDigest`. The admin actions are `uploadStoreDriverRelease`, `rollOutStoreDriver` and `rollBackStoreDriver`. The three old names stay readable as `HISTORIC_ADMIN_ACTIONS`, so an existing log still parses, and no host writes them.
  - **Kernel and adapters:** the `HostAdmin` methods are `recordStoreDriverRelease`, `getStoreDriverRelease`, `storeDriverState`, `storeDriverDeclarations`, `holdStoreDriver`, `releaseStoreDriverHold`, `beginStoreDriverRollout` and `finishStoreDriverRollout`, and each takes `driver`. `ScopeStoreRunner.kind` is `driver`, and the host option `scopeStores.kinds` is `scopeStores.drivers`. The directory tables are `store_driver_releases`, `store_driver_rollouts`, `store_driver_current` and `store_driver_holds`, keyed by `driver`, and `vertical_scope_stores.kind` is `driver`. A directory built before the rename is moved onto these names on its next start, rows kept. A directory that ran the older code again (a rollback) holds both names: the start drops the name that holds no rows, and the one holding rows ends under the new name. When both hold rows, both are left as they are, and the start logs a line naming the tables and the remedy: restore a directory dump taken before the older code ran again, or export the `store_kind_*` rows, carry over any still wanted, and drop the `store_kind_*` tables by hand. Until then a directory dump of it is refused at restore. A directory restore maps an older dump's names the same way, leaves out an empty duplicate, and refuses a dump in which both names hold rows.
  - **Control plane:** the routes are `/store-drivers/:driver`, `/store-drivers/:driver/releases`, `/store-drivers/:driver/rollouts` and `/store-drivers/:driver/rollback`. The builder client's methods are `getStoreDriver`, `uploadStoreDriverRelease`, `rollOutStoreDriver` and `rollBackStoreDriver`.
  - **CLI:** `substrat store-kind … --kind <kind>` is now `substrat store-driver … --driver <driver>`. The old command and the old flag each exit naming the new one.
  - **Release bundles:** a release bundle's package is `driver_<name>/` instead of `kind_<name>/`. The store entry's import placeholder is `__SUBSTRAT_STORE_DRIVER__`.

  What did not change: a store script is still `substrat-store-<driver>-<vertical>`, with the driver id in the same position and the same `[a-z0-9]+` grammar, and its canary script is still `substrat-store-<driver>--canary`. Release bytes are still stored under `<driver>/<sha256>`. Both strings keep the shape they had, because the driver id is the value the kind id was. `tenantStores: [{ binding, kind: 'relational' | 'blob' }]` is a different concept, and it keeps its `kind`.

- 9ceb545: Upload links: four tightenings after the first release's review.

  **A family no longer admits an active type.** In an `uploadLinks.contentTypes` allowlist, `image/*`, `text/*` and every other family now leave out the types a browser runs rather than shows: HTML, `text/xsl`, `multipart/x-mixed-replace`, the types a browser sniffs for HTML (`application/unknown`, `unknown/unknown`), every XML type (`text/xml`, `application/xml` and any `+xml` subtype, such as `image/svg+xml` or `application/xhtml+xml`) and every WHATWG JavaScript MIME type (`text/javascript`, `application/javascript`, `application/x-javascript`, `text/ecmascript` and the rest). An exact entry still admits one on purpose (`['image/*', 'image/svg+xml']`). An absent allowlist still admits every well-formed type, these included. The rule is `isActiveContentType` in `@substrat-run/kernel` (`ACTIVE_CONTENT_TYPES` plus every `+xml`), and `uploadContentTypeAllowed` applies it in both the route and the redemption, to the type normalized by `normalizeUploadMediaType` (parameters, whitespace and case dropped, and `image/jpg` spelled `image/jpeg`), which is also how a redemption records it, including one a host makes by calling `redeemUploadLink` directly. An allowlist entry spelled `image/jpg` therefore never matches. A type that is not exactly one `type/subtype` after that (`isMediaTypeEssence`: a comma-separated list, a comma or whitespace after the subtype, a NUL, CR or LF, a missing or extra part, or a `*` wildcard, which only an allowlist entry may be) is refused by every allowlist, an absent one included, and the route answers 415. A link minted under a family that a vertical relied on for SVG or HTML now answers 415 for those files. Name the type to keep taking them.

  **A wrong path is the same 404 whatever the link's state.** The target named in the path is judged before whether the link is pending, used, expired or revoked, so a spent link at another entity's path now answers 404 (`upload_link_wrong_target`) instead of 410. `ScopeHost.inspectUploadLink` takes an optional fourth argument, the target, and both adapters judge it in the kernel. A wrong path still spends nothing.

  **A malformed secret never reaches the scope.** The route checks the secret's shape (`isUploadLinkSecretShape` from `@substrat-run/contracts`: `sbup_` and 43 base64url characters) before it resolves the host or the scope. It answers the same 404 an unknown secret gets. The kernel holds every lookup to the same shape.

  **`mountUploadLinkRedeem` no longer takes a `path` option.** It always listens at `/api/attachment-uploads/:entityType/:entityId/:secret`, the path `mintUploadUrl` returns and the one whose secret `invocationLog` redacts. A custom mount matched no minted URL and wrote its secret to the log. `invocationLog` now also redacts any path segment that starts with `sbup_`, wherever it sits.

  `uploadLinkContractSuite` adds cases for the principal-only mint and revoke (a consumer is refused both), redemption from another scope and another tenant, the active-type rule and the target-before-state answer, all run by both adapters.

### Patch Changes

- 98f09fe: A scope now checks, before it applies a pending migration, that the migrations its deployed code registers are the ones the platform stores for that version. The control plane derives one digest from the version's stored migrations and injects it into both uploads (the push and every serving upload) as the `SUBSTRAT_MIGRATIONS_DIGEST` binding. `migrationSetDigest` in `@substrat-run/kernel` computes it over the authored migrations, and both adapters run it over the authored steps the host registers. Kernel-derived migrations (`search/…`, `state/…`, `list/…`, named as such by `isDerivedMigrationVersion`) are left out on both sides, because whether a stored set carries them depends on the CLI that pushed it. Both sides decide by version name, so an authored migration versioned under one of those prefixes is not compared at apply either; the journal still holds it once applied. The pure host takes the same digest as its `migrationsDigest` option.

  **Behaviour change:** a mismatch means the build that is deployed registers other migrations than its push declared. The scope then applies nothing and fails closed through the existing `migration failed for <module>@<version> — scope fails closed:` record. The record names both digests and the registered migrations (up to 20, then a count). The fix is to push again from the build that is deployed.

  What is not checked: a scope with nothing pending, which never computes the digest; a version whose migrations the platform does not hold (`unheld:<id>`), which gets no binding; a script uploaded before this change, which gets the binding at its next serving upload; and a vertical on an adapter release from before this change. This is an integrity check that runs inside the deployed adapter, not an isolation boundary.

  `substrat push` now treats a module declaring `entityStates` the way it treats one declaring `searchables` or `lists`: without a resolvable `moduleMigrations` in the vertical's kernel, it carries no migrations rather than an incomplete set.

- af096c6: The platform now runs the orphan-attachment sweep on its scheduled pass. The sweep is off until the platform turns it on, and it runs as a dry run before it deletes anything.

  **The phase.** `runPlatformSweep` takes `orphanAttachments: { mode, sweepScopeFn, batch?, rng? }`. Left unset, the phase is skipped. Each pass visits at most `batch` active primary scopes (default 25). The window starts at a random point in the id order and wraps around, so every scope is reached over enough passes. The report counts three standing conditions apart, and none of them is an error:

  - scopes the pass may not judge (`refused`);
  - deployments built before the pass existed (`unsupported`);
  - deployments that hold no attachment store for the tenant (`noStore`).

  **A delete needs a dry run of the same scope first.** In `delete` mode a scope is swept for real only when the admin log holds a dry-run row for it from the last seven days. Any other scope gets a dry run instead. Every pass that finds or deletes an orphan writes a `sweepOrphanAttachments` admin-log row (`admin.recordOrphanSweep`). The row carries the counts and every key deleted, or every key a pass would delete.

  **The control plane decides before any deployment judges.** For each scope it checks four things in its own directory: the scope is active and primary, it is bound to a vertical, its tenant is active, and every copy-ledger entry for it is `done`. Only then does it call `POST /internal/attachment-sweep` on the script the directory routes the scope to: its serving script, else its bound version's. There is no fallback to another script, and the control plane never asks its own host. The route requires `dryRun` and `copiesSettled: true`. It also requires `expectedVersionId`: the version the directory says runs on that script. A script deployed as another version refuses the pass, and so does one that carries no version identity when the pass is destructive. The route takes no instant from the body, and it answers 501 on a host built before it. A destructive pass writes its own log line in the deployment, with the scope, the counts and the deleted keys.

  **A deployment with no attachment store answers so.** A pass whose deployment holds no attachment store for the tenant now returns `bucket: 'none'`, after every refusal the scope's copy makes, instead of failing. It does so only when the scope holds no attachment row either. A scope that holds files but has no store has a missing store binding, and its pass still fails. A store that held nothing answers without the marker.

  The control plane's mode is `ORPHAN_ATTACHMENT_SWEEP`, with the values `off` (the default), `dry-run` and `delete`, and its window size is `ORPHAN_ATTACHMENT_SWEEP_BATCH`. `docs/architecture/orphan-attachment-sweep.md` has the rollout.

  The dashboard's activity view reads the new admin-log rows as "swept orphan attachments".

- 39ccfea: Attachment bytes that no row points at can now be swept, and nothing can sweep the bytes of a row that committed.

  **The sweep.** `host.sweepOrphanAttachments(tenantId, scopeId, { dryRun?, limit?, copiesSettled? })` is one pass over a scope's attachment keys (`scope/<scopeId>/att/<ulid>`). It deletes an object only when no `_substrat_attachments` row names it, its id is more than seven days old, and the scope is clear of its restore fence. Age and fence are judged against the host's own clock (`clock` on the pure adapter, `orphanSweepClock` on the hosted one, both set at construction). A pass takes no instant from its caller. The scope condemns each candidate first, in one transaction, into the new spine table `_substrat_attachment_condemned`. Only a condemned object is deleted. A dry run condemns and deletes nothing and reports the keys a pass would delete. Other scopes' keys, other features' keys and malformed keys in the same bucket are never judged. Both adapters implement it. Nothing runs it on a schedule yet: the platform's pass is a separate change.

  **An upload whose id was condemned is refused.** Both adapters' attachment insert, an upload-link redemption included, refuses a condemned id in its own transaction (`conflict`, reason `attachment_condemned`). So an upload racing a pass fails instead of committing a row without its bytes. A restore or carry whose dump would bring back a row for a condemned id is refused the same way, before anything is dropped. `pnpm lint:attachment-writers` refuses a new writer of attachment rows that skips either check.

  **A rewind or a restore now refuses when its fence cannot be written.** This is a behaviour change. Every PITR rewind and every restore of a scope first writes a fence object into the tenant's attachment bucket, and the sweep deletes nothing of that scope for 35 days after it, because a Durable Object keeps 30 days of point-in-time history. If the fence cannot be written, the rewind or restore is refused before anything is replaced: availability is traded for never losing a restorable row's bytes. The error says so, and the operation can be retried once the bucket answers. A rewind also refuses a scope that holds files and whose tenant it cannot tell. The control plane now names the tenant on `/internal/rewind`, and otherwise the scope's own provision receipt does.

  **Only the scope's own live copy judges.** Both adapters refuse a scope that is not active (archived, reaped, or under a suspended tenant) and a fork or a preview. With a directory, the hosted adapter reads the scope's record before it addresses the scope's storage, so a reaped scope is never woken. Its scope object also refuses on its own when its storage was reaped, when its delivered lifecycle is not active, when it holds nothing at all, when it is a copy a carry wiped or kept, and when its provision receipt does not name the tenant.

  **No pass while another script's copy is unsettled.** While the copy ledger holds any entry for the scope that is not `done` (pending, eligible, kept, retained, or a state added later), the pass is refused, because that copy may hold rows, uploads among them, that the serving copy lacks, or may still turn one up. `done` is the only settled state (`SETTLED_COPY_STATES`, an allowlist). A deployment with no directory cannot read the ledger, so it refuses unless its caller says it checked (`copiesSettled: true`).

  **What the sweep cannot protect.** A restore from a dump older than 35 days can bring back rows whose bytes were swept, the same exposure a removed attachment already has.

  `orphanSweepContractSuite` holds each guard on both adapters with the others out of play: a pass racing a held upload, an in-flight upload a pass leaves alone, a restore the fence protects, and a fork and a foreign tenant refused. The hosted adapter's own cases cover the receipt, the copy markers and the rewind fence. `SqliteScopeHostOptions.wrapBlobStore` lets a deployment or a test wrap the per-tenant store.

- 6f5f12b: A request started by another one through a peer call can now be related to it. The invocation line has an optional `parentInvocationId`, written only when there is one, so every other line is unchanged. A peer call carries the calling request's id on the `x-substrat-parent-request-id` header, from `peerClient` through the egress worker and the router to the target's `/internal/vertical-invoke`. The target now runs the operation under its own request id, so its events are stamped, and writes one invocation line per peer call, naming the caller as the parent (`parentInvocationId`) and the caller's scope, which the router names in the platform-verified body (`parentScopeId`). The tenant on that line is the one in that body. The parent id is the caller's own claim: each hop passes it on only as a single ULID and drops anything else, and it is used only to relate two requests. The dashboard's request panel lists the caller as "Caused by … peer call" and opens it in the calling app when the team holds that app. Otherwise it shows the id without a link. The read stays bound to the team's own tenant.

  A purge schedule's run now runs every purge in its pass under the run's own invocation id, on both adapters, so the purges' events and deliveries join the run's line. Before, each purge minted an id that no line named.

  The dashboard's create, retry and resume failure toasts now name the request id when the answer carried one.

- 754fc62: A peer now holds only what the version serving the scope declares for it. Narrowing a peer's entry in `peers`, or removing the peer, used to leave every existing install holding the old permissions, because provisioning only ever adds them. Now the first call after the promote no longer has a permission the running version dropped, on every install, with no reconcile needed. The grant an earlier version wrote stays in the scope as a record but counts for nothing, and switching the peer off and on again does not bring it back. Declaring the permission again makes it held again, and a grant a tenant took away stays taken away. The per-scope peer status read (`peerGrantsStatus`, what the dashboard's peer panel shows) follows the same rule: a peer that holds no permission the running version declares reads `ungranted` rather than `on`, and a switched-off peer still reads `off`. Both adapters evaluate every check through the new kernel export `boundToPeerDeclarations`. It fails closed: if the running declaration cannot be read, a peer holds nothing. `@substrat-run/contract-tests` adds the `peerModNarrowed` and `peerModWithoutCaller` fixtures. The peers section of `PERMISSIONS.md` and the permissions guide now say that a narrowing takes effect at promote.
- c7eb5fa: A promote acknowledgement now answers one review. The review a promote shows is computed against the version prod points at when it is read, and a promote by someone else in between used to leave the acknowledgement standing for a diff that was no longer the one applied. The migrations read (`/versions/:id/migrations?base=`) now answers a `review` binding beside the diff it shows: the base version and a digest of the stored rows the review was computed from (each side's id, permission and migration digests, and every stored migration with its declared moves and discards). A promote carries it as `acknowledge.review`, and the control plane recomputes the digest from its own rows and refuses, as `precondition_failed` with reason `promote_review_stale`, when prod no longer points at that base or the digest differs. The sent digest is only compared, never read as the diff. The channel pointer now moves by compare-and-set, in one transaction with its history row: of two promotes judged against the same base, one moves the channel and the other is refused as stale and records nothing, where both used to land.

  **Behaviour change:** a migration acknowledgement without a binding is refused when the migration digest moved (`precondition_failed`, reason `promote_review_unbound`), because it is the acknowledgement that lets a migration, and any data loss it declares, reach live data. An older `substrat promote --ack-migrations` is refused that way, and the refusal says to upgrade to a CLI release whose `substrat promote` supports `--review` (this one). A permission-only acknowledgement without one is still honoured, so an older client keeps promoting where no migration changes; a binding, when sent, covers the permission diff too.

  `substrat promote` prints a `--review <token>` with every refusal that prints the diffs, and takes it back with `--review`; a stale or unbound refusal prints the diffs as they stand now, with the new token. The dashboard's promote dialog sends the binding with every promote, and when prod moved it reads the review again and asks again from scratch, saying so, with nothing ticked carried over. The console's promote dialog binds its acknowledgement to the review it read and, refused as stale, reloads the channel and shows the new review. The refusal's header line in `substrat promote` now quotes a version id that is not a plain id, as the migration listing already did.

- 439efc1: A scope rebind's migration acknowledgement now answers one review, as a promote's does. `GET /tenants/:tenantId/scopes/:scopeId/rebind-review?vertical=<target>` returns what the rebind would apply: the target vertical's serving version over the version the scope is bound to, each migration with its SQL and declared moves and discards. Beside it is a `review` binding: the scope's bound version, and a digest of both sides' stored rows that is taken under its own tag, so a promote's binding is never accepted as a rebind's, or the reverse. `POST …/rebind-vertical` takes it as `acknowledge.review`. The control plane recomputes the digest from its own rows and refuses with `precondition_failed`, reason `rebind_review_stale`, when the scope is no longer bound to that version or a promote on either vertical has moved what the review showed. The read follows exactly the rebind's own visibility. It is one shared rule: a workspace credential needs to be able to read both verticals (its own, or a listed one), and everything else answers the same 404, for the read and for the rebind. The migration SQL itself is shown only to staff and to an owner of both verticals; anyone else gets `migrations: null` and `migrationsWithheld: true`, with the digests-differ fact and the binding, so a workspace can still acknowledge and rebind onto a listed vertical.

  A rebind now moves the scope's route and its version pointer in one write. That write is conditional on the scope still being bound to the judged version and on the target still serving the judged version, on both adapters (`bindScopeVersion` gains the additive options `servingRef` and `expectedServing`). Before, these were two writes, and a promote on the target landing between them left the route on the new script and the pointer on the old vertical. A promote that lands while the data is being copied now refuses the rebind as stale; the scope keeps serving from where it was, and both copies are kept.

  **Behaviour change:** an `ackMigrations` without a binding is refused when the two migration digests differ (`precondition_failed`, reason `rebind_review_unbound`). The refusal says to upgrade to a CLI release whose `substrat scope rebind` supports `--review`, which this one does. `substrat scope rebind` prints the migrations and a `--review <token>` with every digest, stale or unbound refusal, and takes it back with `--review`. The dashboard's and the console's Move dialogs now read the review before they ask and show the migrations. They send each install's binding, and when a version changes under them they read the review again and ask again from scratch.

- 4574ab8: A store driver rollout or rollback now pages across any number of verticals (#2312). Each request walks at most 300 verticals and uploads at most 100 scripts, then pauses. Posting it again continues from a walk ledger the directory keeps per declaration, so a vertical declared between posts is still walked and none is walked twice. The fleet-size refusal (409) is gone. `ROLLOUT_FLEET_MAX` is renamed `ROLLOUT_WALKS_PER_REQUEST`, and a rollout answer carries `remaining`. A failure part way returns every vertical the attempt reached, earlier requests included; past 300 it ends `diverged`, and the rollback, which pages the same way, converges the fleet.
- 3025154: The control plane now derives a version's migration digest itself, instead of storing the digest the push sent. It derives it from the migrations the push declares in its manifest, with their declared moves and discards, and from the manifest's store classes. Those migrations are what the platform stores and what the promote review shows. The promote gate, the bind snapshot and the lineage rebind compare the derived value, so the digest they compare and the migrations the review shows are always the same set. `migrationDigestOf` in `@substrat-run/contracts` is the one implementation: `substrat push` hashes with it, and the control plane re-derives with it.

  **Behaviour change, at push:** a push that carries its migrations under a digest that is not theirs is refused before anything is uploaded (`validation_failed`, reason `migration_digest_mismatch`), on `/verticals/:slug/deploy` and on the raw version publish alike. A CLI whose push digest covers the SQL and its declarations is unaffected. One from before the SQL entered the digest is refused, and the refusal says to upgrade the CLI.

  **Behaviour change, at promote:** a version whose manifest carries no migrations has nothing to derive a digest from. That covers a version pushed before manifests carried them, one whose SQL is over what a manifest carries, and one with no manifest. It is stored as `unheld:<version id>`, which equals no other version's digest, so every promote to or over it asks for the migration acknowledgement, and the refusal says why. Before this, such a version was compared by the digest its push sent.

  Versions stored before this change keep the digest their push sent until it is derived. Each directory re-derives them: the Durable-Object directory in bounded batches on its backfill alarm, and both adapters on any read of a version the backfill has not reached yet, so no gate compares a pushed digest in the meantime. A restore of a dump taken before is derived again the same way.

- d6ba289: Scope stores: a key revocation or a store entry fix now reaches every store script without a push (#2309).

  - **Control plane:** what the platform builds every store script from (both key lists, the entry, its verifier and the compatibility flags) is one digest, `storePlatformFingerprint`. The scheduled pass rebuilds every existing store script whose build is older than it, at the release the script already runs, and never moves a script to another release or creates one. Each pass walks a bounded number of scripts (`STORE_REBUILD_SUBREQUESTS`, default 500 subrequests, 5 a script) from a per-driver cursor and resumes there on the next pass. It runs under the shared hold a push takes, so a rollout or rollback excludes it and a paused rollout keeps its scripts where they are. A script it could not rebuild is retried on every pass and recorded as an ops failure. A finished walk is walked again a day later. A walk that finished within an hour of new lists appearing is walked again after that hour and reads as `settling` until then, because a control plane still serving the older lists during a deploy can upload a script after the walk read it. The window is `STORE_REBUILD_SETTLE_MINUTES` (60 by default), and status prints when the lists were first walked towards and when the next automatic walk is. Only a walk that began after the window proves the fleet current. `substrat store-driver rebuild --deploy-finished` lets a person attest that no control-plane deploy is rolling out, so the walk that run starts proves it once done; the attestation is audited. A re-walk at lists already proved reads `current (re-verifying)` until a script fails. A vertical whose stores cannot be named is walked by its script's name, so it counts as a failure only if its script exists and cannot be rebuilt.
  - **API and CLI:** `GET /store-drivers/:driver` adds `rebuild`: whether every script is current, and the scripts that may not be. `POST /store-drivers/:driver/rebuild` runs a pass now, for a person only (as the other release writes), audited as `rebuildStoreDriver`. `substrat store-driver rebuild --driver <driver>` calls it, and `store-driver status` prints the rebuild's state.
  - **Kernel and adapters:** a `store_driver_rebuilds` directory table and three `HostAdmin` methods (`storeDriverRebuild`, `claimStoreDriverRebuild`, `advanceStoreDriverRebuild`), plus `recordStoreDriverRebuildRun` for the audit row. The row's lease keeps two passes from walking one driver at once. A new fingerprint restarts the walk.
  - **Runbook:** `secrets/store-keys.md` says how long the rebuild takes for a fleet size. It also says that an old key counts as revoked only once `store-driver status` reads `scripts: current`.

- 3608db6: An upload-link redemption whose reply was lost can be retried safely. The redeemer names the request with an `Idempotency-Key` header: 16 to 255 visible ASCII characters with no space, `"` or `\`, such as a UUID. The structured-field form `"…"` is read without its quotes. The spend records the key's SHA-256 beside the link in a new nullable column, `_substrat_upload_links.redeemed_key_hash`, which both adapters add to an existing scope on its next open.

  A later request for the same link, with the same key and the same bytes (size and SHA-256) and within the link's lifetime plus 10 minutes (`UPLOAD_LINK_REPLAY_GRACE_SECONDS`), gets the stored record back with **200** instead of 201. It writes no bytes, no row and no event. The same key with other bytes is **422** (`upload_link_replay_mismatch`). Every other request for a spent link gets the same 410 as before, with the same headers and body: no key, another key, after the window, or after the file was removed or swept. A retry that races the first request has its own bytes removed and is answered as the replay.

  `ScopeHost.inspectUploadLink` takes an optional `idempotencyKey`, `UploadLinkRedeemInput` gains `idempotencyKey`, and `redeemUploadLink` answers a `RedeemedUploadLink`, which carries `replayed: true` on a replay. A malformed key is `validation_failed`. `@substrat-run/contract-tests` adds `uploadLinkReplayContractSuite`, run by both adapters.

- Updated dependencies [98f09fe]
- Updated dependencies [0292dc0]
- Updated dependencies [b190e40]
- Updated dependencies [eda31d1]
- Updated dependencies [af096c6]
- Updated dependencies [39ccfea]
- Updated dependencies [6f5f12b]
- Updated dependencies [754fc62]
- Updated dependencies [c7eb5fa]
- Updated dependencies [1df1b93]
- Updated dependencies [6c1e359]
- Updated dependencies [439efc1]
- Updated dependencies [e550dec]
- Updated dependencies [4574ab8]
- Updated dependencies [3025154]
- Updated dependencies [9ae6644]
- Updated dependencies [d6ba289]
- Updated dependencies [2e503da]
- Updated dependencies [3608db6]
- Updated dependencies [9ceb545]
  - @substrat-run/kernel@0.149.0
  - @substrat-run/contracts@0.149.0

## 0.148.0

### Minor Changes

- c4a0352: An operation can mint a single-use, short-lived upload URL for one attachment on one entity, so a caller with no session (an MCP client's shell, a `curl`) uploads a file without sending base64 through a tool call. An `attachmentTargets` entry opts in with `uploadLinks: { maxBytes, contentTypes? }` (at most 25 MiB; absent, a mint is refused), and `ctx.attachments.mintUploadUrl({ entity, filename?, maxBytes?, ttlSeconds?, visibility? })` returns `{ id, secret, path, expiresAt, maxBytes, filename }`. It checks the target's `writePermission` on the entity as the caller, for a principal only, and lives ten minutes by default and an hour at most. `ctx.attachments.revokeUploadLink` and `ctx.attachments.uploadLinks` take a link back and list them, never with the secret.

  `mountUploadLinkRedeem` from `@substrat-run/vertical-host` mounts `PUT`/`POST /api/attachment-uploads/:entityType/:entityId/:secret`. It reads the body under the link's size, decides the media type (the request's, else the extension, else the bytes; PDF, PNG, JPEG and GIF must match their bytes) and hands it to `ScopeHost.redeemUploadLink`, which writes it through the ordinary attachment write: bytes first, then the row and `attachment.added` in one transaction, authored by the principal who minted the link and checked against the target's `writePermission` as them again at redemption. The link is spent in that same transaction, so any refusal leaves it unspent. Answers: 201, 404 (unknown secret, or a path naming another target), 410 (used, expired or revoked), 413, 415, 403. The answer is `no-store`, carries no `ETag` or `Location`, and drops the CORS headers an outer layer set. `invocationLog` writes the secret segment of that path as `[redacted]`.

  Only the secret's SHA-256 is stored, in the new kernel-owned `_substrat_upload_links` table, and a module that persists the secret is refused as it is for `ctx.capabilities`. A copy of a scope starts with no links. Three kernel-authored events, `attachment.upload-link-minted`, `attachment.upload-link-redeemed` (written with the `attachment.added` it caused, and naming the attachment) and `attachment.upload-link-revoked`, join the reserved set. `ScopeHost` gains `inspectUploadLink` and `redeemUploadLink`, both optional like `getCapabilityAttachments`. `lint:permissions` renders an _Upload links_ section for a vertical that declares one, and `@substrat-run/contract-tests` adds `uploadLinkContractSuite`, which both adapters run. Existing upload routes and their behaviour are unchanged.

- a8b0842: Add a staff/service API and `substrat connection bind|bindings` for existing Planima and Fortnox connections. Verify the landing permission in the serving scope before binding, reject copy or mismatched-vertical targets, and audit binding changes. Read hosted connector permissions from the serving deployment rather than the control plane's placeholder scope. This door does not grant new authority or change sweep cadence.
- 6b558f3: A Cloudflare host with no runner and no chosen transport calls a scope store through the platform hop (#2288), whether or not it has a control plane. An ambient `SUBSTRAT_STORE_*` namespace is used only when the host is given `transport: 'binding'` or a runner, and `transport: 'platform'` beside runners is refused. On the platform hop the host's local store size, export and erase refuse with `unavailable` instead of answering that there are no stores.
- 7f8c6bf: Export, wipe, erasure and the meter reach every scope-store binding any version of the vertical has declared (#2286), so an object under a binding a later version dropped is still reached, whatever moved the scope off the version that declared it. A restore still imports only what the destination's running version declares, and the router still admits only that version's bindings.

  `@substrat-run/kernel` adds `HostAdmin.verticalScopeStores`: every binding any version of a vertical declared, with its kind, read by its keys from a directory record (`VERTICAL_SCOPE_STORES_DDL`), with no per-version work once the vertical is indexed. `publishVersion` keeps that record in the transaction that inserts the version, and refuses (`conflict`, 409 at the push) a version that declares an existing binding as another kind, judged against every older version, or one binding twice: a binding keeps its kind for the life of its vertical. A vertical whose versions were stored before the record is indexed by its first read or publish. `@substrat-run/adapter-sqlite` and `@substrat-run/adapter-cloudflare` keep the record, and `@substrat-run/contract-tests` holds both to it.

  `@substrat-run/control-plane-api` adds `runningVersionStoresOf`, the running version's stores alone; `scopeStoresOf` is now the union. A backup, a full pull or a fork's export leaves out a binding only an earlier version declared when its export is empty, and refuses (409) one that still holds data, naming the binding: declare it again in a version the scope runs, or reap the scope without a backup.

- d175d87: A scope is taken out of routing before its stores are wiped (#2285). The snapshot delete, the preview reap and the sweeper's snapshot reap first decide every refusal they can (the reap claim, a copy the platform cannot reach, stores that cannot be named), then unbind every hostname of the scope, then wipe its stores, then delete it. `HostAdmin.unbindHostname` takes an optional owner, and the unroute passes it: a hostname is removed only while its row still names that tenant and scope, decided by the delete itself, so a name rebound to another scope meanwhile stays bound there. A refused reap leaves the scope routed and untouched.

  Subject erasure is fenced against a bind, a promote, a rollback or a serving re-upload that lands while the stores are erased. `@substrat-run/kernel` adds `SubjectErasureFence` and one shared claim (`SUBJECT_ERASURE_CLAIM_SQL`): it requires the scope's bound version, serving pin, erasure epoch, copy inventory and the serving pointer's exact (ref, version) pair to still be what the erasure read. `finalizeSubjectShred` takes it as `expected`, and `shredSubject` takes it as an optional `fence`, so the direct arm claims the same way, and a moved scope answers 412 with the key kept. `@substrat-run/adapter-sqlite` and `@substrat-run/adapter-cloudflare` take that claim, and `@substrat-run/contract-tests` holds both to it. `@substrat-run/control-plane-api` adds `unrouteScope`, `claimScopeScriptReap` and `drainScopeScriptCopies`.

### Patch Changes

- c4a0352: An attachment whose row has committed keeps its bytes. Previously, a failure after the commit (the consumer drain that delivers `attachment.added`, or on the Cloudflare host a call to the scope that rejects without an answer) reached the upload as a refusal, and the refusal deleted the stored bytes. That left an attachment row pointing at nothing and, for an upload link, a spent link. Now a drain fault after the commit is logged and the upload answers with its record; the event stays queued, and the next drain in the scope delivers it. The Cloudflare host deletes the bytes only when the scope answered a refusal. When the call fails without an answer, it keeps the bytes and rethrows, because the row may have committed.
- a9cbb6d: A scope-store kind's release is stored, canaried and rolled out by a person (#2300). `substrat store-kind upload` stores a kind's package under its sha256, before or after its pin lands; `rollout` canaries a pinned release on the platform's own object through every reserved operation, then moves every vertical that declared the kind, holding the kind against pushes while it does; `rollback` returns to the immediately previous good release. A failure returns the verticals already moved. Each pin now names the `schema` its release migrates to, and no move lowers it.
- Updated dependencies [ad3ca19]
- Updated dependencies [c4a0352]
- Updated dependencies [f855218]
- Updated dependencies [a8b0842]
- Updated dependencies [00253e0]
- Updated dependencies [a9cbb6d]
- Updated dependencies [7f8c6bf]
- Updated dependencies [d175d87]
- Updated dependencies [1bf5425]
  - @substrat-run/contracts@0.148.0
  - @substrat-run/kernel@0.148.0

## 0.147.0

### Minor Changes

- 7a1ab65: An app that keeps no owner of record (no `resolveOwner` hook) now receives what each new version declares on its existing installs. Until now its reconcile answered 501, so an install provisioned before a version that adds a peer, a schedule or a connection grant never received it, and a peer's calls stayed refused.

  The platform's reconcile and `substrat scope provision` now ask for the ownerless reconcile (`ownerless: 'seat'`). The vertical seats only the tuples its running version declares: schedule grants, peer permissions, and the connection grants the platform delivers. It also re-applies the switches the platform recorded off. It changes nothing else. It writes no owner, leaves roles, entitlements, identity links and sealing keys as they are, and reconciles no entity-grant shapes. It answers `owner: null`. `substrat scope provision` then says the owner was not re-sourced, and that a locked-out owner is not repaired by it. An app that keeps an owner of record but has none for the install still answers 409, and is retried until the record exists. An entitlements delivery does not ask for the ownerless reconcile and is refused as before. `adapter-cloudflare` adds `seatScopeLocal`, which only seats a scope already provisioned for that tenant.

  The console's "Re-run provisioning" says the same when no owner was re-sourced. The "What this app calls" panel now names the second reason a target can grant an app nothing: its install predates the version that declares the app as a peer.

- cb957bc: `getScopeStore` is a door of its own. It checks the tenant and the scope, builds the object name itself, and returns a stub whose `invoke` takes an operation and an input. A `substrat.*` operation is refused before the store is called. A store that answers `{ error }` becomes a `StoreError`, whose taxonomy code comes from the status and whose own code and body ride along. The Cloudflare host reads `SUBSTRAT_STORE_<BINDING>` from the worker env, a direct binding for local development and tests; a hosted upload carries no store binding. The pure adapter checks the directory and then calls the `ScopeStoreRunner` configured for that binding; with no runner configured it refuses.
- 4d14a81: Subject erasure reaches scope stores. `shredSubject` calls `substrat.erase` after the scope-side redaction and before the subject key is destroyed, so a store that errors leaves the key and a retry converges. The receipt gains `storeErasures`. An orchestrated erasure calls the stores once, through the platform's own path to the store script, and passes that result into `finalizeSubjectShred`.

  Erasure fails closed (#2242). A scope that may hold a store has its stores erased, and one whose stores cannot be named or reached refuses the erasure (503) with the key kept. A Cloudflare host with no control plane, a store binding and no `scopeStores.vertical` refuses `unavailable` instead of answering an empty list. The control plane's rule is gated on the store-kind registry, so while no kind is registered erasure proceeds as before. `ControlPlaneApiOptions.storeKinds` names the registry a control plane judges against (`STORE_KINDS` by default).

- 1ce756e: An invocation line names the scope-store calls a request made: the binding, the operation, whether it succeeded, and how long it took. The vertical passes nothing. The platform runs each request in an `AsyncLocalStorage`, and a store stub reads the request's record from there. An observer passed to `getScopeStore` still wins, and a call made outside a request is neither logged nor refused. The input is not on the line, and neither is the store's error body. A request that made none keeps the line it had. A request that made more than 16 has its first 16 named and the rest counted in `storeCallsDropped`.

  A store operation name is now a fixed label: no `@`, no whitespace, no `:`, at most 64 characters (`storeOperationName`). The door refuses any other name before the call, so it never reaches a line. A kind's catalog is held to the same rule.

  The platform entry imports `node:async_hooks`. A wrapped script that has neither `nodejs_als` nor `nodejs_compat` is uploaded with `nodejs_als` appended to its flags. A script that opts out with `no_nodejs_als` keeps its flags; with no `nodejs_compat` either, its line names no store calls.

- b854efd: A scope dump carries its scope stores. `stores` lists each binding with its kind and opaque tables, and defaults to an empty list, so a dump from before stores still loads. On a host that runs its stores itself (the pure adapter, in dev and in tests), export, import, restore and snapshot carry them, and reap and fork delete wipe them before the scope's own storage goes. A restore refuses, before anything is written, a binding that is not bound, a store of another kind, and stores for a scope with no vertical. The scope's tables load before its stores. A backup copies the stores unsealed, and a masked export omits them.

  Hosted, the control plane reaches the stores through its own path to the store script (#2254), never through the vertical. With no store kind registered it reaches none, and every copy runs as before.

- 23840a7: The storage gauge samples scope stores. Each binding's size is kept beside the scope database, one row per day, and `/meters` adds it up when a sample exists. The sweep reads them on the same pass as the database, at most once a day, and retention drops them on the same horizon. A day that measured no store at all is recorded, so a version that drops its last binding stops being billed for it. A deployment that cannot read store sizes is not counted as failing, and one scope's store read is bounded by a deadline, so a hung store fails that scope rather than the whole pass.
- 1ad1426: The platform can call a scope store's reserved operations. `substrat.size` answers `{ bytes }`, `substrat.erase` takes `{ subjectId }` and answers `{ erased }`, `substrat.export` answers `{ tables }`, `substrat.import` takes `{ tables }`, replaces the object and answers how many tables it wrote, and `substrat.wipe` answers `{}`. `callReservedStoreOperation` is the only caller, and it refuses any other name. `HostAdmin.scopeStoreSizes` reads each declared binding and writes the access log.
- b4bb938: A restore re-erases tombstoned subjects from scope stores without ever refusing the restore. The replay reads the target scope's erasure marks and, when the source is a scope of the same tenant on this host, the source's too. When the source is unknown (another host's backup, an upload, a deleted snapshot), the restore still lands and returns `storeErasureIncomplete: true` with `storeErasureSourceUnknown: true`; the restore route answers `incomplete` and `sourceUnknown`. The result is present only when `storeErasuresReplayed > 0` or `storeErasureIncomplete`; absent means no erasure had to be replayed and none is missing, which is also what `restoreScope` returned before. The kernel exports `replayStoreErasures`, which both adapters and the control plane use. A hosted snapshot reports its fork's replay on its answer the same way. The restore route refuses, before any write, a dump store whose binding the destination's version does not declare or whose kind differs. The control plane now names a scope's stores from the version its script runs, through one resolver, `scopeStoresOf`, used for backup, full pull, the full tenant export, snapshot, reap, restore, erasure and the sweep. Before, an install on the serving pin was backed up, reaped, restored and erased without its store. The router's route read applies the same rule, and gives a scope pinned to a script other than the current serving one no store. A store list that cannot be resolved refuses with 503 once a store kind is registered (`mayHoldScopeStores` in contracts), and a hosted control plane with no route to the store scripts refuses rather than skips (`unreachablePlatformScopeStores`). A store-call validator is no longer duplicated: the store-call request uses contracts' `storeOperationName`, which also refuses whitespace other than a space. An orchestrated shred with no platform path to the stores no longer hands the host an empty erasure list, so a host with co-located stores erases them in the finalize, as its direct shred does. A vertical no longer serves `/internal/scope-store-sizes`, `/internal/scope-store-erase`, `/internal/scope-store-export` or `/internal/scope-store-import`, and `VerticalClient` loses `scopeStoreSizes`, `scopeStoreErase`, `scopeStoreExport` and `scopeStoreImport`: the control plane signs the object name and calls the store script itself, for size, erase, export, import and wipe, so the vertical holds neither the store namespace nor the key.
- cb957bc: A scope-store kind can ship a runner: `kind`, `start`, `stop`, and `invoke(address, request)` where the address is the tenant, the vertical, the scope and the binding. The pure adapter binds those runners on the host. The Cloudflare adapter uses a runner when one is configured and the injected binding otherwise. The same contract suite runs on both: a declared binding reaches its object, an undeclared binding is refused, two scopes do not share an object, two verticals do not share an object, and a reserved operation is refused by the stub.

### Patch Changes

- 8ff761c: The control plane now refuses a vertical's own durable-object binding that takes a per-tenant or scope store's name, as the push already did. Both use `storeNamesOfBindings`. A scope store's error envelope is read only with a status from 400 to 599, and a `StoreError` carries the store's body to a client only for a 4xx whose JSON is at most 1 KiB (`STORE_BODY_MAX_BYTES`). Both adapters start and stop scope-store runners through `scopeStoreLifecycleOf`. A retried start no longer starts a runner twice. `close` waits for a start in flight, so no runner starts after it, and then calls `stop` on every runner even when one throws, reporting several failures as an `AggregateError`. An own durable-object binding is also compared with the injected per-tenant and scope runtime names, as every static binding is.
- 873d117: A restore or an import that carries scope stores is refused before any write when the destination scope runs a vertical other than the one the host is pinned to, or when a store in the dump names no kind. Before, the pin was checked only after the scope's tables had been replaced or the scope created, and a store with no kind skipped the kind check. A Cloudflare host with no control plane now exports, imports and wipes a scope's stores under the vertical it was given. Before, each of these refused because it read a directory the host does not have. None of the three is refused on a scope that is not active: a reap backs up and wipes an archived scope, and a snapshot or a full pull may copy a suspended one. `substrat scope pull` writes a pull that carries scope stores as the `.dump.json`, so restoring it restores the stores too, and removes a `.sqlite` an earlier pull of the same scope left. A `.sqlite` file holds only the scope's tables.
- Updated dependencies [9926c53]
- Updated dependencies [8ff761c]
- Updated dependencies [cb957bc]
- Updated dependencies [cb957bc]
- Updated dependencies [4d14a81]
- Updated dependencies [5b1c20f]
- Updated dependencies [1ce756e]
- Updated dependencies [b854efd]
- Updated dependencies [23840a7]
- Updated dependencies [1ad1426]
- Updated dependencies [b4bb938]
- Updated dependencies [cb957bc]
  - @substrat-run/contracts@0.147.0
  - @substrat-run/kernel@0.147.0

## 0.146.0

### Patch Changes

- 381f120: Peer calls now find an app installed under its tenant-pinned name. A push pinned to a tenant registers the vertical as `<tenantSlug>/<slug>`, while `substrat.calls` and `peers` usually name the bare `<slug>`. The resolver used to report such a target as "not installed in this tenant", the app's peer panel showed an empty target picker, and an explicit binding was refused.

  A bare name now also matches the pinned spelling, but only in the calling app's own tenant, using the directory's slug for that tenant. It never matches another tenant's `<other>/<slug>` (a listed vertical someone else owns), and never the reverse: a declared `acme/crm` does not match a bare `crm`. An exact install wins over the pinned one, so a tenant running both still resolves. Two pinned installs stay ambiguous until one is bound. The rule is `peerVerticalSpellings` / `samePeerVertical` in the kernel. It applies to the router's call, a queued call in the drain (`resolvePeerInstance` on both adapters), explicit bindings and the dashboard's peer panel. A caller whose bare slug resolves to its own scope is refused as a self-call, on both legs. `resolveVerticalInstanceFrom` and `resolvePeerInstanceFrom` now take the tenant as `{ id, slug }`. Pass `slug: null` to match names exactly.

  At the target's door, `verticalCaller` gains an optional `tenantSlug`. Only the platform sets it, from the directory. `peerCallerAt` maps a pinned caller onto the bare `peers` entry it matches. A declaration naming the caller's full registered spelling still wins. A door built before this ignores the field and matches exactly, as before. A peer-called target is now dispatched under its registered name, the same name its public dispatch uses.

  Cross-vertical event edges keep exact matching, and so does `HostAdmin.resolveVerticalInstance`, their read.

- a55d75e: Every response to a stamped request now names its request (#2192).

  The id the platform mints for a request, the invocation id the dashboard's request view opens, goes out as an `x-substrat-request-id` header (`REQUEST_ID_HEADER`) on every response the request gets. That covers an operation's answer, a refusal, an error the envelope rendered, a vertical's own routes and a response passed straight through. The platform's entry sets it, so a hosted vertical carries it after the next control-plane deploy without a new push, and the `invocationLog` middleware sets it where no platform entry runs. A cross-origin browser reads it only where the response exposes it: `mountPublicSurface`, which answers CORS for the vertical, now exposes it, and a vertical that answers its own CORS lists `REQUEST_ID_EXPOSED_HEADERS`.

  A problem body rendered for such a request carries the same value as `requestId`. That includes a refused permission's 403, which `mountOperations` answers through `mountPlatformSurface`'s envelope, and a vertical's own `problemResponse`. It is a new optional member of the `problem` schema, so every published OpenAPI document gains it.

  Module code reads the same id as `ctx.requestId`. In an operation it is the request's id, and `null` on an in-process call that carried none. In a consumer it is the delivery's id, the one its invocation line carries: the originating request's when the event is delivered inside that call, and a freshly minted one on a retry, a drain, or the tail of a call that carried no id. In a schedule run it is the run's id. Harness code reads it as `requestIdOf(c)`. The id is opaque, and a request nothing stamped answers exactly as before.

- Updated dependencies [381f120]
- Updated dependencies [a55d75e]
- Updated dependencies [56b0af0]
  - @substrat-run/contracts@0.146.0
  - @substrat-run/kernel@0.146.0

## 0.145.0

### Minor Changes

- e786ff0: A version can no longer strand people a link bound (#2178).

  People a binding invite bound to their record keep the shape until they are released, and every way of releasing them needs the shape: an unbind needs it to bind, a retirement needs it to be a bootstrap shape, an erasure finds them through the holder the scope recorded. A version that removes a binding shape, moves its holder to another table or column, turns it into a sharing shape, or drops a key from it without retiring that key is now refused wherever it would come to run where the shape binds: a promote (judged against the channel's version and against each owned scope a private promote re-points), a bind, and a route onto a serving script. A rollback to a version from before the shape is refused the same way. No acknowledgement passes it. Retiring is the way through: keep the shape with every key in `retired` and none in `permissions`, then drop or move it in a later version. A retirement reaches an install only when that install reconciles the retiring version, so each primary install a move reaches is also judged from the version it last reconciled, and the drop stays refused until every one has. An install with no receipt (a kill switch, a rewind or a restore cleared it, or it is new) counts as not reconciled until the sweep's next pass, and the refusal names the installs it waits for. Dropping only `bind` is still allowed. The promote, the serve and the bind also judge from the version served in place and from what each install runs.

  - contracts: `bindingShapeBreaks`, `bindingShapeRefusal` and `BINDING_SHAPE_REFUSAL`; `assertNoBindingShapeBreak` judges two stored manifests and fails closed on grant shapes it cannot read. The registry diff reports a holder change (`grantChanges[].holder`, read by `holderLabel`), and `grantShapeHolderNotes` says it, so every review of a promote shows it.
  - kernel: `scopeMoveOf`, the before/after running versions of a bind or a route change, shared with the export-break gate; `PROVISIONED_VERSIONS_SQL`, the distinct versions the installs a promote or a serve moves last reconciled.
  - adapters: `promoteVersion`, `setVerticalServing`, `bindScopeVersion` and `setScopeServingRef` refuse such a move `precondition_failed`, ahead of the acknowledgements. `bindingImpact` refuses it too, so a caller that asks before moving data stops first.

- f49cc49: A binding shape whose `bind` a version dropped stays guarded: a later version may not remove it, move its holder, or drop one of its keys unretired while any install has people bound through it (#2184).

  Dropping `bind` stops new links and leaves the people already bound holding the shape. The binding-shape gate judged only the registry's `bind`, so once a version dropped it, a later version could remove the shape and strand them. Each install's reconcile now reports the binding shapes links have ever bound in it (the scope's sticky `shape-bound` records), the directory records them beside the receipt, and the gate counts a bootstrap shape with a table holder as binding wherever an install bound it.

  - contracts: `bindingShapeBreaks(from, to, boundEver?)` and `assertNoBindingShapeBreak(…, { boundEver })`; `mayHoldBound(shape)`. `Scope.boundShapes` (`{ versionId, types }`, counting only while `versionId` is the receipt's).
  - kernel: `topUpEntityGrantShapes`'s last pass answers `boundEver`. `ReconcileOutcome.boundShapes`, written by `markScopeProvisioned` in the same write as the receipt. `PROVISIONED_VERSIONS_SQL` groups by the reported set and by the version each install runs (rows stay per version and set, not per install), and **takes five parameters now: bind them with `provisionedVersionsParams(vertical, serving, ownerTenant)`**. `installReconciled(scope, runningVersionId)` takes the version the scope runs. A receipt behind what its installs run is judged as unreported for what they run (`strandJudgmentsOf`, the one rule both adapters' doors apply). `boundEverOf`, `boundShapesColumn`, `boundShapesOfColumn`. An install that has not reported is behind, in the same share of the sweep's window as one behind on its retirements, and **a `reconcileScopeFn` must now resolve `{ retirementsFinished, boundShapes }`** for an install to stop being reconciled each pass.
  - adapters: a directory migration adds `scopes.bound_shapes` (nullable, no backfill: every existing install reconciles once more, and until it does it is judged as having bound every table-held bootstrap shape of its version). The hosted `provisionScopeLocal` (adapter-cloudflare) answers `boundShapeTypes` whenever it reconciled shapes; a kill switch clears the column with the receipt.
  - vertical-host: `/internal/reconcile` answers `boundShapeTypes`. As with the retirement count, a vertical needs **both** packages at this release to report it; a version with no bootstrap shape held by a table needs neither.
  - control-plane-api: `reconcileOutcomeOf` reads the answer, keeping the types of the sent shapes held by a table.

- bb4f18d: A grant of a key that a declared entity-grant shape protects, made on a parent entity, no longer reaches a record of the shape's type (#2177). On such a record the key is held only by the shape's own grant there, or at the node, by a role or a scope-level grant. The protected keys are those of a `'grantee'` shape and of a binding shape. Direct grants of them on such a record were already refused. A direct grant of one on a parent entity of another type was accepted, and the permission walk carried it down onto every record of the shape's type beneath that parent.

  - **The walk stops at the record.** When a check of a protected key walks up the parent edges, it still looks for a grant on a record of the protecting type, but it does not climb past it. A grant on the parent is still written and still applies to the parent itself, and to anything beneath the parent that the walk reaches without passing through such a record. Keys the shape does not protect walk as before. Role and node-level grants are not affected.
  - **Existing grants are covered too.** The stop is applied when the check runs, so a grant on a parent made before this release, or before the scope recorded the shape, stops reaching the shape's records from the next check on. A vertical that relied on such a grant to reach a protected record has to give the shape on the record instead.
  - **Capabilities and live roots walk the same way.** An `act` capability rooted above such a record no longer reaches it for a protected key. A live subscription whose root is checked by a protected key is nudged about a row beneath the root that the key reaches only through such a record only when the subscriber's own check of the key on that row allows it. A holder by a node-level grant or by the record's shape still is; a holder by a grant above the record no longer is. `reachesWithin` and `ancestorsWithin` take an optional key and stop where its check stops. Without a key they walk every edge, as a vouched root does.
  - **Recorded as K-48**, the one exception to rule 3 of the permission algebra.
  - `ScopeTupleReader` gains a required `shapeProtectedTypes(relation)`, which both adapters answer with the kernel's `shapeProtectedTypesQuery`. The explicit-grant refusal reads the same query. A check reads it at most once, and only when the walk is about to climb from an entity that has parent edges. A node-level check, a hit on the entity itself, and a miss on an entity with no parents read nothing extra.

- 48e9503: A binding-shape drop now waits for the retirement to have finished in every install, not only for each install to have reconciled the retiring version (#2185).

  A reconcile that gave a retirement up (`retirementsLeftOpen`) used to write its receipt all the same, and its answer about retirements never reached the control plane, so the install read as done and the retirement was never run again. The reconcile now reports how many retirements it left open, and the directory records, beside the receipt, the version whose retirements finished in that scope. The gate judges an install whose retirements did not finish as still holding the keys its version retires, and the sweep counts it behind, so the next pass runs the retirement again.

  - contracts: `retiredKeysOf(shape)`, the keys a retirement takes back, reused by the kernel's reconcile and the gate. `Scope.retirementsFinishedVersionId`.
  - kernel: `HostAdmin.markScopeProvisioned` takes an optional `ReconcileOutcome` (`{ retirementsFinished }`) and writes both columns in one write. `PROVISIONED_VERSIONS_SQL` groups by (version, finished); `installReconciled` makes one install's group. An install whose retirements did not finish is behind. The sweep's window is shared between installs whose receipt is behind, which take most of it, and installs behind on their retirements alone, which are owed a quarter (at least one slot); a slot one class does not need goes to the other, so neither class starves the other. **A `reconcileScopeFn` that resolves `void` now means "not finished, ask again"**: it writes the receipt with no finished version, so every install it reconciles stays behind and is reconciled on every pass. A host running its own sweep should resolve `{ retirementsFinished }`.
  - adapters: a directory migration adds `scopes.retirements_finished_version_id` (nullable, no backfill: every existing install reconciles once more). The hosted `provisionScopeLocal` (adapter-cloudflare) counts `retirementsLeftOpen` whenever it reconciled shapes; a kill switch clears both columns.
  - vertical-host: `/internal/reconcile` answers the count adapter-cloudflare's host returns. A vertical needs **both** packages at this release to report it: an older `@substrat-run/adapter-cloudflare` counts nothing and an older `@substrat-run/vertical-host` answers nothing, and either way the platform counts the retirements of a version that retires a key as not finished. Push a version built on current releases of both before dropping a shape you retired.
  - control-plane-api: `reconcileOutcomeOf`, and the reconcile and provision routes record the outcome. A governed restore, and a kept copy restored forward, now clear the receipt (and the finished version with it), as a rewind already did: the data loaded may predate a reconcile, a finished retirement included, so the sweep reconciles the install again.

- fac4f0a: `EntityDef.stamps` takes the updated pair, `updatedAt` and `updatedBy`, held true by the host on every row a call emits about (#2166).

  - A derived create writes all four stamps. A derived update writes the updated pair with every write it makes; one that sends nothing still writes nothing.
  - The host holds the pair on every row an operation, a consumer or an imported-event handler emits about. The row must carry that call's `ctx.now()` and principal, or the call fails `internal` and rolls back. **An authored handler on an entity that declares the pair, and forgets to stamp a row it emits about, now fails**: set `updated_at` and `updated_by` wherever you write the row. The host reads the emits, not the writes. An emit about a stamped row counts as a write to it, so a handler that only announces the row stamps it too. A write that emits only about another entity, such as the parent, is not checked. A deleted row is not checked. Neither are kernel writes (archive, trash, restore, links, attachments, grants), which leave the pair as it was, nor an emit rolled back inside `ctx.atomic`.
  - An entity that declares no updated stamp is never read, and a scope with no such entity pays nothing.
  - `defineEntities` also refuses a stamp kind named twice, and an updated stamp on a composite primary key, which no event can name.
  - The manifest gains `updatedStamps`, derived by `manifestEntities()`. It is optional and additive, and absent when no entity declares the pair, so existing manifests are unchanged.

### Patch Changes

- 5554b23: **Behaviour change to a documented rule (#901): a kernel state move no longer moves an entity's version** (#2191). `ctx.archive`, `ctx.unarchive`, `ctx.trash` and `ctx.restore` change no field anyone read. They set only the kernel's own `_substrat_*_at` columns. So the version, which an operation's `If-Match` is compared against, now skips their four events. Before this, a client that read a row, moved it and then sent a guarded write got `412 precondition_failed` ("changed since you read it") although nothing had changed, and the move operations hand back no `ETag` it could have used instead. Now the tag it holds still matches. A real edit in between still refuses it.

  - Contracts exports `ENTITY_STATE_MOVE_TYPES`, the four move types, and the kernel's `entityVersionQuery` leaves them out. The query is now `ORDER BY id DESC LIMIT 1` over the existing `(entity_type, entity_id, id)` index, so it still walks the index and does not aggregate. Both adapters run the same SQL.
  - **Archive is not write-refused.** A trashed row is refused to every operation whose declared check names it except one that declares `trashed: 'admits'` or `'purges'` (a restore, a delete for good, the purge), and a guarded one of those still compares its `If-Match`. An archived row is refused to none: an edit sent with a tag read before someone archived the row is admitted, lands on the archived row, and the row stays archived.
  - Only these four. The other kernel-authored events about an entity (a link or relink, a grant top-up or retirement, a holder bound or unbound, an attachment added or removed) still move the version. Whether any of them is content is a separate decision.
  - A row whose only events are moves, such as one seeded without an event, has no version, as it had none before it was moved.
  - **At deploy:** the rule changes for a vertical when it is next pushed on a release carrying this. A client holding a tag it read from a row whose newest event was a move, or an idempotent replay recorded from such a call, gets one `412` on its next guarded write, re-reads and carries on. That is the safe direction: no write is admitted that the old rule would have refused for a content change.

  The concurrency docs (`concepts/api-design`, `concepts/scope-host`) state the rule.

- Updated dependencies [e786ff0]
- Updated dependencies [f49cc49]
- Updated dependencies [6aaf822]
- Updated dependencies [bb4f18d]
- Updated dependencies [2c75a0d]
- Updated dependencies [48e9503]
- Updated dependencies [5554b23]
- Updated dependencies [3782c4c]
- Updated dependencies [fac4f0a]
  - @substrat-run/contracts@0.145.0
  - @substrat-run/kernel@0.145.0

## 0.144.0

### Minor Changes

- 835409e: Binding invites: a `become` link can also bind its claimant to their own record (#1686).

  A customer invite is not delegation. It does not hand someone a share of the inviter's authority. It binds the person who claims it to their own record: a contact, a customer, an employee. The rights that come with that record are declared in the vertical's model, reviewed at the permission checkpoint, and never carried by the link. The link names only which record.

  - **The declaration.** An `ENTITY_GRANTS` shape gains an optional `bind: { permission }`. It is valid only on a `bootstrap` shape whose `holder` is the table form (`{ table, idColumn, principalColumn }`), and the permission must be a declared key that is not one of the shape's own current or retired keys. Whoever holds that ordinary key on a record may invite its person with a link, and may unbind them. The holder column should be one of the entity's erasure subjects, not an `erasable` field, and its `idColumn` should be unique. A binding shape's keys are refused to every direct grant on a record of its type, as a `'grantee'` shape's are. A grant on a parent entity of another type is not refused yet; #2177 tracks that. Once a scope has recorded a binding shape for a type, the type's keys stay refused to direct grants there, whatever later versions declare. The record is made at the first reconcile that carries the declaration, and it covers a key a later version adds to the shape. That is permanent and per scope, and it fails closed by design:
  - A vertical that removes the binding shape and wants those keys plain-granted again must use new key names. A retirement takes the keys back from their holders but does not lift the refusal, and nothing clears the scope's `shape-bound` record.
  - A scope the binding was never declared in is unaffected. `PERMISSIONS.md` gets a column for it, and the version-to-version diff says when a shape gains or loses a bind (`grantChanges[].bind`, and a holder note). Omitted when unset, so a registry that binds nothing keeps its digest.
  - **The reconcile records it.** Each reconcile records the reached registry's binding shapes in the scope (holder column, bind key, current keys) beside the grantee keys, on its first pass. The claim and an unbind read that record, never the vertical's code, so a scope not yet reconciled with a binding declaration binds nothing. A version that drops `bind` but keeps the shape with the same table holder keeps the holder recorded. Only the bind key goes, so nobody can mint, claim or unbind, and an erasure still releases. The Cloudflare host now runs the pass for a registry with no shapes too, so a version that drops its last grantee or binding shape stops refusing direct grants and stops binding on that host as well.
  - **The mint.** `principalBecomeCapabilityInput` takes an optional `bind: { entity }`. Besides the existing bound on the target, the host's bounded mint refuses with nothing written: `bind-not-declared` (no binding shape for that type in the scope's reconciled registry), `bind-record-missing`, `bind-record-ambiguous` (more than one row of the holder table carries the record's id), `bind-record-bound` (a row with the record's id already names a person; refused, never re-bound), `bind-record-held` (the column names nobody, but someone already holds the record's shape, for example a person given it before the column was written: unbind them first), and a `coverage` naming the bind key when the minter does not hold it on that record. The link carries the action in a new nullable column, `_substrat_capabilities.action` (JSON `capabilityAction`, `{ kind: 'bind', entity }`), which both adapters add to existing scopes on start. A `become` capability record carries it as `action`, so the operator's capability list and the console card show a bind link as one. `capability.become-minted` gains an optional `action` field. A bind link's holdings digest is stored as `bind:<digest>`, so a host from before this change, which reads no `action`, fails its digest compare and refuses the link (revoking it as `holdings-changed`) instead of spending it as a plain `become`.
  - **The claim is one transaction.** The exchange judges the bind again before it takes the use: the binding still declared, the record there and naming nobody, the minter still holding the key on it. Any refusal is the exchange's one refusal (`null`) and leaves the link unspent. A link whose minter has lost the key, or left, is refused this way. After the use is taken, in the same transaction, the record's column is set to the claimant, the shape is granted (its marker and current keys), and a new kernel-authored event, `entity.holder-bound` v1, goes on the record's history with the capability as actor. The column write is counted by `RETURNING` and must touch exactly one row. It is never counted by `changes`, which on a Durable Object counts index entries too. A failure inside any of it rolls the use back too. The exchange's answer gains `bound: <entity>`.
  - **The unbind.** A new bounded host verb, `unbindEntityHolderBounded(tenantId, scopeId, caller, entity)`, on `SqliteScopeHost` and `CloudflareScopeHost`. The caller must hold the bind key on the record. It clears the column on every row with the record's id. It then releases every holder of the shape on the record from the spine, not from the column: each live marker, and everything its holder holds on the record. That includes whoever a link bound even if module code has since rewritten the column, a key the shape dropped without retiring it, and a holder given the shape before the column was written. It also revokes a direct grant of a key outside the shape that was made to that holder on that record, and reports it in `removed`. Each release writes one `entity.holder-unbound` v1 (the caller as actor). The verb answers `boundedUnbind`: `{ ok: true, unbound: <principal>[] }`, a `coverage`, or `bind-not-declared`. vertical-auth mounts it for any vertical as `mountUnbindRoute(app, deps)`, at `POST /api/bindings/:entityType/:entityId/unbind` (403 naming the key, 404 for a type the scope does not bind).
  - **Erasure unbinds.** It covers every type the scope binds now or has ever bound. The first reconcile that records a binding shape writes a sticky spine record, `(shape:<type>, shape-bound)`. No reconcile removes it, and module code cannot write it. The erased subject's id is matched against every such type, as a module's declared erasure matches its subject columns whatever the type, so ids that are not ULIDs (integers, say) can collide across types. The erasure reads two things before any module erasure runs: the holders on the record that is the erased subject, and the erased person's own markers, plus the rows whose column names either. After the module hooks, in the same transaction, it releases each holder from the spine and clears the column where the row survived and the holder is still recorded. A hook can still find rows by the binding column, and a record a hook or a `delete` removed is released all the same. The erasure writes no event for this, since an event naming the erased subject would be a new copy of it.
  - **People already bound keep the shape until they are released**: by an unbind while the shape binds, by an erasure, or by retiring its keys. That holds whatever a later version does to the declaration. A version that drops `bind` leaves no unbind. One that removes the shape or moves its holder leaves erasure and retirement, and #2178 tracks refusing such a version at push.
  - **Kernel.** `unbindEntityHolderBounded`, `ENTITY_UNBIND_OPERATION`, `allowedFor`. `becomeMintCheck` takes an optional `bind`, and `exchangeCapability` an optional `allowed` dep (the checker's `check`, for the minter).
  - **Not reached.** A link the bind would now refuse still lists as `open` in `becomeLinkStates`. Its state reflects the holdings digest, not the bind.

### Patch Changes

- e47eb53: An attachment refusal keeps its code on Cloudflare (part of #113). A refused `upload`, `list`, `open` or `remove`, whether on `host.attachments()`, `getConnectorAttachments()` or `getSystemAttachments()`, used to reach the caller as a bare `Error` carrying only its sentence. It now arrives as the `permission_denied` it is, with its `permission` extension and the same sentence, as it already did on `adapter-sqlite`. A vertical serving one of these refusals keeps its 403, now read from the code, and stops logging `vertical-host.untyped-refusal` for a throw it never made. One status moves to match `adapter-sqlite`: a connector's dispatch-time read of an attachment its delivery does not name answered 400, because its sentence names no permission. It now answers 403. And on a copy of a scope that a carry moved to another script and wiped, a stale upload or list of a vertical whose modules declare no migrations is refused as a `conflict` with the copy's own sentence, a 409 like an operation on the same copy, where it answered 400. (With migrations, the first call on such a copy fails closed re-applying them, unchanged.)

  The ScopeDO answers these refusals through new `…Reply` methods. Its throwing methods stay for a coordinator from before this release during a deploy. `@substrat-run/contract-tests` adds `attachmentRefusalContractSuite`.

- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
- Updated dependencies [134e6c2]
- Updated dependencies [6dc8097]
  - @substrat-run/contracts@0.144.0
  - @substrat-run/kernel@0.144.0

## 0.143.0

### Minor Changes

- 7eb1b3c: **Breaking:** the kernel no longer exports the live-socket close codes or the socket cap (part of #1978).

  - `LIVE_CLOSE` is now defined in `@substrat-run/contracts`, and in its zero-import `./wire-headers` subpath beside `LIVE_MODE_HEADER` and `LiveRefusal`. A browser bundle can import the close codes without the rest of the package. The kernel no longer exports it; import it from `@substrat-run/contracts` instead.
  - `LIVE_SOCKETS_PER_PRINCIPAL` is the hosted adapter's own limit, and now lives in `@substrat-run/adapter-cloudflare`. The kernel no longer exports it. The limit is unchanged: 8 sockets per principal per scope.
  - ticket0's desk app reads the close code from `@substrat-run/contracts/wire-headers` instead of keeping its own copy of `4429`.

- e55e06c: **Breaking:** a module registration's handlers are bound to its declared operations by a type (#1835). Migrate in two lines:

  - Replace `operationInputs: operationInputsOf(ops), operations: { … } satisfies OperationImpl<typeof ops, OperationContext>` (and any `operationConcurrency` / `operationIdempotencyOptOuts` line) with `...operationsFor(ops)({ … })`, imported from `@substrat-run/kernel`.
  - A module with no declared operations wraps its map as `...undeclaredOperations('why it has none', { … })`. Code that reads a registration's handlers reads `registration.operations?.handlers`.

  What changes:

  - `ModuleRegistration.operations` is now a `BoundOperations`, one value holding the `handlers` and the three maps derived from their declaration: `inputs`, `concurrency` and `idempotencyOptOuts`. The `operationInputs`, `operationConcurrency` and `operationIdempotencyOptOuts` fields are gone, so a registration can neither forget a map nor pair its handlers with another declaration's. Only `operationsFor` and `undeclaredOperations` produce the value. It is a class with an ES-private brand, so a hand-written `operations: { … }`, a spread of a bound value or a copy with one map swapped does not compile. Both adapters also refuse such a value at registration (`assertBoundOperations`). Apart from that new refusal, what the host parses, compares and refuses is unchanged.
  - `operationsFor(ops)(handlers)` holds the handlers exactly to the declaration. A missing, extra or mistyped handler is a compile error at that entry, and so is one whose type was erased: cast `as never` or `as any`, or typed with `any` parameters or an `any` return. From the same declaration it returns the input schemas the host parses with, the `If-Match` concurrency map and the idempotency opt-outs.
  - `@substrat-run/boundary-lint` adds **R11**, for the casts no type can see. It refuses:

    - an `as` or `<T>` on the whole map, at an `operations:` key, the shorthand `operations`, a binder's handler argument, or the initializer of the local name handed over there;
    - a cast on any entry of the handlers a binder is given;
    - a cast to `BoundOperations` or `ModuleRegistration['operations']` anywhere in module code.

    A deliberate cast goes in a `boundary-lint-allow R11` … `boundary-lint-end R11` block. **R2** also refuses module code importing a test seam: `@substrat-run/kernel/testing`, `@substrat-run/contract-tests` or `@substrat-run/engine-test-kit`.

  - `@substrat-run/contract-tests` exports `testOperations(handlers, derived?)`. With handlers only, it is the `undeclaredOperations` shorthand its fixtures use. With `derived`, it is the test seam the refusal suites use to hand the host maps that no binder made, built through the kernel's new `@substrat-run/kernel/testing` subpath.
  - The engines and the `create-substrat` template now bind through `operationsFor`. Their behaviour is unchanged.

- dfb653b: An operator can revoke a capability on a hosted scope (part of #1686). Before this, the platform's `revokeCapability` refused every scope served by a vertical's own deployment, so a leaked link share could be seen in the console but not stopped.

  - `HostAdmin.revokeCapability` on the shared control plane now reaches the deployment that serves the scope, through a new `capabilityDelegation` option on `CloudflareScopeHost`. The admin log row stays on the control plane, and the record names the operator as its revoker. With no delegation configured, a hosted scope is still refused `unavailable`.
  - `HostAdmin.revokeCapability` is audited intent-then-outcome on both adapters, as the kill switches are (kernel `auditedCapabilityRevoke`; `revokeCapability` joins `AUDITED_CHANGE_ACTIONS`). An intent row lands before anything is revoked. Then the outcome is one of:

    - `applied`, with the record as it stood;
    - `refused`, when the scope holds no such capability, or the deployment refused or predates the route;
    - nothing yet, when the answer was lost or named another capability. The scheduled settle then closes the intent as `unknown`.

    So a revoke that landed is never missing from the admin log.

  - `provesNothingChanged` now lives in `@substrat-run/contracts`. `@substrat-run/control-plane-client` re-exports it unchanged.
  - `mountPlatformSurface` mounts `POST /internal/capabilities/revoke`, behind the platform secret like the rest of `/internal/*`. It answers `{ before }`: the record as it stood, or `null` when the scope holds no such capability. That answer is never a 404, because a 404 is how a deployment built before this route says so. `VerticalScopeHost` gains `revokeCapabilityLocal`.
  - **Breaking:** `CloudflareScopeHost.revokeCapabilityLocal` now returns the record as it stood (`CapabilityRecord | null`) instead of a boolean. A check against `null` still works. A check of `=== true` does not.
  - `VerticalClient.revokeCapability` makes the call. A deployment built before the route answers 501 "redeploy the vertical", and nothing is revoked. An answer lost in transit is a 502 that says to read the capabilities before retrying.
  - The control-plane API gains `POST /tenants/:t/scopes/:s/capabilities/:id/revoke`, staff only like the capability read, with `revokeCapability` on the staff client. It answers 204, and again for a capability already revoked. It answers 404 for a capability the scope does not hold.
  - `contracts` gains `capabilityRevokeRequest` and `capabilityRevokeAnswer`.
  - The console's Capabilities card has a Revoke button, with a confirm, on every capability still acting: live ones, and used-up ones whose sessions keep acting until they expire.

- f1c6c9a: The entity-grant shape reconcile no longer scans every tuple in a scope on each pass (#2083). Before, a reconcile, which runs on every provision, read the whole `_substrat_tuples` table for each declared bootstrap shape even when nothing had changed, and on a large rollout it read it again for every batch.

  - A new partial index, `_substrat_tuples_shape_marker` on `_substrat_tuples (object, subject) WHERE relation = 'bootstrap'`, holds only the shape markers. Both adapters create it in the scope schema, and an existing scope builds it once, the next time it wakes. The kernel exports it as `SHAPE_MARKER_INDEX_DDL`.
  - Each pass reads at most ten markers per row of work its batch allows (5000 at the default batch of 500), and the next pass resumes where it stopped. A reconcile over a large scope is now a series of short transactions in which each walk reads each marker once, whether or not anyone needed a key.
  - If an older deployment grants the old shape behind the point a running reconcile has reached, a holder missing a key the shape gained is topped up at the next reconcile. A holder given a key the shape retired is caught by the confirming walk. Each retirement now makes one more walk from the first marker before it records itself finished, and keeps walking until a walk takes nothing. A grant that lands behind that confirming walk keeps the retired key, the same as a grant made after the retirement finished.
  - Confirming walks that take keys are capped at three per shape per reconcile, so a steady stream of new grants of a retired key cannot keep one reconcile running. At the cap, the retirement is left open without its record, and the next reconcile runs it again. `HostAdmin.reconcileEntityGrantShapes` then returns `retirementsLeftOpen`, which is present only when nonzero.
  - The grantee and own-record backfills read only the shape's entity type, through the existing `(object, relation, subject)` index.
  - `topUpEntityGrantShapes` takes an optional `after` cursor and returns `next` in place of `done`. `HostAdmin.reconcileEntityGrantShapes` only gains the optional `retirementsLeftOpen`.
  - `@substrat-run/contract-tests` adds `shapeReconcilePlans`. An adapter uses it to have its own SQLite plan every statement a reconcile sends.

- 9454e61: **Breaking:** `ctx.platformRequests` now returns `PlatformRequestEntry[]` instead of `PlatformRequest[]`. A journal row whose id, kind, status, attempts or time does not decode comes back as an `UndecodablePlatformRequest` beside the other rows, where it used to make the whole read throw (#1637).

  This is `minor` rather than `major` because the fixed group is 0.x. In 0.x semver, a minor bump is where a breaking change goes, and `major` would mint 1.0.0. Every package in the fixed group moves to the same version.

  **What a vertical changes.** Narrow before reading any other field:

  ```ts
  import { isUndecodablePlatformRequest } from "@substrat-run/contracts";

  for (const r of ctx.platformRequests({ kind: "connector:scrive" })) {
    if (isUndecodablePlatformRequest(r)) continue; // or show r.decodeError
    r.status; // 'pending' | 'done' | 'failed', as before
  }
  ```

  The variant names the row without carrying it, in the same grammar as `withheldEvent`. It holds the five identity columns as they are stored, as text (`null` for SQL NULL), and `decodeError` names every column that did not decode. It carries no payload, requester, result or error text. A healthy journal never returns one. Only a restored dump can hold such a row, because `ctx.sql` refuses writes to `_substrat_*` tables.

  - **Reads:** `ScopeHost.listPlatformRequests` and `listPlatformRequestHistory`, the vertical-host routes and `VerticalClient` return the same union.
  - **Drain:** it never runs a handler on the variant.
    - When the stored id is still an id, the drain settles the row `failed` (`validation_failed`, platform origin), as it already does for a row whose JSON did not decode.
    - When the stored id is not an id, nothing can settle the row. The drain leaves it pending, reports it as `PlatformDrainReport.unsettleable` and drains the rest of the queue past it.
    - That row keeps one of the scope's 32 pending slots until an operator repairs it.
  - **Sweep:** `platformRequestDrainTotals` gains `unsettleable`, defaulted to 0 so stored rows still parse. While the count is above zero, the fleet `platform-request` sweep row is `failed`, and `PlatformSweepReport.platformRequestUnsettleable` names each scope, logged in the `platform-sweep` line.
  - **Dashboard:** the integration drawer shows such a row as **Unreadable**, with the columns that broke. It used to show an empty list.
  - **Kernel internals:** `rowDecoder` gains `finishOr`, and `platformRequestOf` returns the union.

### Patch Changes

- Updated dependencies [e55e06c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [e55e06c]
- Updated dependencies [dfb653b]
- Updated dependencies [f1c6c9a]
- Updated dependencies [6c44d57]
- Updated dependencies [9454e61]
  - @substrat-run/contracts@0.143.0
  - @substrat-run/kernel@0.143.0

## 0.142.0

### Minor Changes

- c78098a: **Breaking:** the kernel no longer exports the host-side code it deprecated in 0.136.0 (part of #1978). The code now lives in its new homes. If you still import one of these names from `@substrat-run/kernel`, import it from the package below; it is the same function.

  - **`@substrat-run/vertical-host`**: `invocationLog`, `withInvocationLog`, `invocationStampOf`, `fieldCoverageArmed`, `INVOCATION_RECORD_KEY`, `readRoutedNode`, `RouterAssertionError`, `kickFlags`, `assertPlatformCall`, `PlatformCallError`, and the types `InvocationLogContext`, `InvocationRecord`, `InvocationStamp`, `ModuleWorker`, `IncomingRequest`, `RoutedNode`, `HeaderReader` and `ReadRoutedNodeOptions`.
  - **`@substrat-run/adapter-cloudflare`**: `analyticsEngineConnectorCallRecorder`, `CONNECTOR_CALL_DATA_POINT_LAYOUT`, `connectorCallDataPoint` and `AnalyticsEngineDatasetLike`.
  - **`@substrat-run/control-plane-api`**: `isTerminalDispatchFailure`, `isTerminalProviderError`, `providerErrorStatus` and `RETRYABLE_CLIENT_STATUSES`.
  - **`@substrat-run/contracts/wire-auth`**, a new subpath: `assertPlatformCall` and `PlatformCallError`, defined here now because the control plane and the social relay check platform calls too. `@substrat-run/vertical-host` re-exports both, so a vertical's import is unchanged. The subpath also exports `secretMatches`, the constant-time compare behind both platform-call and router-assertion checks. It now compares in time independent of the presented value, with the same results as before.
  - **`@substrat-run/contracts`**: `invocationLevelOf`, `InvocationLevel`, `LIVE_MODE_HEADER`, `LiveRefusal`, `PLATFORM_SECRET_HEADER`, `PLATFORM_REQUEST_HEADER`, `EXPORTED_EVENTS_HEADER` and `CONNECTOR_ATTACHMENT_RECORD_HEADER`.

  Two deprecations are withdrawn, and these names stay in the kernel:

  - **The invocation line's shape** (`InvocationLogLine`, `OutputFieldsReport`) stays, beside `invocationLine`, because the scope host writes the consumer and schedule lines with it. `@substrat-run/vertical-host` still re-exports both types. The kernel also gains two subpaths that import nothing at run time, for code bundled in front of every vertical: `@substrat-run/kernel/invocation-line` and `@substrat-run/kernel/ulid`.
  - **`isUpgradeRequest`** stays beside the `LiveReadSurface` contract, because the hosted adapter's live-read door uses it too. `@substrat-run/vertical-host` still re-exports it.

  Nothing a deployed vertical sends, reads or logs changes. The entry module the platform uploads in front of every vertical is now built from `@substrat-run/vertical-host`, and its code is the same.

- 65305a1: Member invites are `become` capabilities (#1686).

  The link an invite hands a new teammate used to be a token whose hash the identity directory kept on its own. It is now a `become` capability in the scope's own Durable Object, minted by the member who invites: it works once (`maxUses: 1`), can be revoked, and its mint and its use are on the scope's spine. What an invite does for people is unchanged. It still never expires, the role is still granted when the invite is made, a withdrawal still stops it, and accepting still answers one refusal for every failure.

  - **Who may mint one.** A principal mints a `become` capability only through the host's bounded verb, and only while it holds everything the target principal holds at the scope: every permission the target holds at the node (scope or tenant level, through its orgs), and every entity-narrowed grant the target holds must be one the minter can exercise on that entity. The check and the write are one scope task, and a refusal writes nothing. Two more refusals: a target holding nothing at the node (`target-holds-nothing`), since an empty set would cover trivially, and a target some `become` link has already been exchanged into in this scope (`target-already-claimed`). A member invite meets neither, since it grants the role first and mints for a principal it has just created. An invite at a role that confers no permission at all now answers `409`.
  - **The link dies when its principal's holdings change.** The mint records a digest of what the target holds: the role keys as assigned, the direct grants and the entity-narrowed grants, at both levels and through its orgs. The exchange recomputes it. If anything changed (a role assigned or taken away, a grant added or removed, an org joined or left), the link is revoked with no revoker and refused, taking no use. A role's definition is deliberately not in the digest: it is the vertical's code, so a release that adds a key to a role does not kill every open invite at it. The minter is not re-checked at the exchange.
  - **A dead link shows as dead.** The kernel's own revoke records its reason in a new nullable column, `_substrat_capabilities.revoked_reason` (`holdings-changed`), carried on capability records as `revokedReason`. A new host read, `becomeLinkStates`, answers open, used, expired or revoked with the reason for each link. It judges a principal-minted link as its exchange would, so one whose principal changed reads as revoked (`holdings-changed`) before anyone tries it, and nothing is written on the read. One call names at most `BECOME_LINK_STATES_MAX_IDS` (100) links and refuses more rather than truncate; both lists ask in pages of it. Both pending-invite lists (`GET /api/invites` and the platform's member roster) show each invite's `link`, and the dashboard marks a dead one.
  - **Who may revoke one.** The kernel bounds the revoker itself: the link's minter, or someone holding everything its principal holds now. A refusal writes nothing, and the host verb answers `{ ok, revoked }` or the coverage.
  - **Contracts.** `principalBecomeCapabilityInput` (the expiry is optional), `boundedBecomeMint`, `becomeMintRefusal`, `boundedBecomeRevoke` and `becomeLinkState`; `scopeMemberInvite` gains an optional `link`; and a new kernel-authored event type `capability.become-minted` (`capabilityBecomeMintedPayload`, v1), whose actor is the minter and whose entity is the capability. `capability.minted` is unchanged.
  - **Kernel.** `becomeMintCheck`, `holdingsDigest`, `readBecomeLinkStates`, `mintBecomeCapabilityAsPrincipal` and `revokeBecomeCapabilityAsPrincipal`. `Holdings` carries the role keys and direct grants beside the expanded permissions. `_substrat_capabilities` gains nullable `target_digest` and `revoked_reason` columns, which both adapters add to existing scopes on start. `exchangeCapability` takes an optional `holdings` dep. `PermissionChecker` gains an optional `holdings` (what a subject holds at a node, node-level and entity-narrowed), which the built-in evaluator implements. A checker without it makes the bound refuse.
  - **Adapters.** `SqliteScopeHost` and `CloudflareScopeHost` gain `mintBecomeCapabilityBounded`, `revokeBecomeCapability` and `becomeLinkStates`. Both are host methods, not module verbs. The revoke reaches only a `become` that a principal minted, never an `act` share or the platform's own claim link.
  - **vertical-auth.** `mountInviteRoutes` takes four more deps, `mintBecomeCapabilityBounded`, `revokeBecomeCapability`, `exchangeCapability` and `becomeLinkStates`, and refuses to create or withdraw an invite without the first two. `mintMemberInvite` grants the role, mints the link and records it, undoing the link and the grant if the record fails. `acceptMemberInvite` and `withdrawMemberInvite` are the shared accept and withdraw. `IdentityDO` gains `inviteMatches`, `inviteLink` and `claimInviteByCapability`, and its invite rows carry `capabilityId`; `withLinkStates` joins them to where each link stands. `createInvite` takes the capability id. A withdrawal revokes the link before it deletes the row, so a failed revoke leaves the row for the retry. The `invite` table gains a `capability_id` column, which the DO adds to existing storage on start.
  - **vertical-host.** `/internal/members/invite` mints the link the same way, and `/internal/members/remove` revokes the link of the invite it withdraws. The host must have the two new verbs, or the member routes answer 501.
  - **Invites minted before this release** still accept by their hash, through `claimInvite`. Unlike an owner claim link, an invite never expires, so that path stays until those invites are accepted or withdrawn.

  Re-push a vertical that mounts the invite routes to move its new invites onto capabilities.

- c56bb34: A tenant's storage is now a stored gauge: `GET /meters` carries a storage figure per tenant and for the fleet, and serving it wakes no scope.

  The scheduled pass samples scope database sizes in a new storage phase, configured with
  `storageGauge: { read }` on `runPlatformSweep`. It measures every scope that holds a store
  (active, suspended, archiving, archived; never provisioning or reaped). An active scope is read
  only when an earlier phase of the same pass already reached it (the platform-intent drain, or
  the executor drain on a host without one), so the serving fleet gains no wake. A non-serving
  scope, which no drain reaches, is read anyway, once a day — unless it was archived straight
  from `provisioning` and so never held data: the new `scopes.archived_from_status` column
  (`Scope.archivedFromStatus`) records the status an archive left, and such a scope is neither
  read nor counted. A scope is due once a day, at most 100 per pass,
  never-tried first and then the longest since a try. A failed read keeps the last stored value
  and is retried a day later, not on every pass. A vertical deployed before
  `/internal/database-size` is a standing condition: its scopes show as failing on `/meters`,
  with the reason, but stay out of the failure digest.

  Samples are kept in the directory's new `_substrat_scope_storage` table, one row per scope per
  UTC day (a later same-day reading replaces an earlier one), for thirteen months, and each
  scope's latest try in `_substrat_scope_storage_attempts`. A reaped scope's rows are deleted
  at reap. The meter's `storage` field (`storageGauge`) says what it
  sums (scope databases only, with attachments, per-tenant D1 databases and the lake named as
  excluded), how many scopes it covers (`sampled` of `total`) and the `oldestReadAt` it is as
  of, plus how many scopes' last read FAILED (`failing`, `lastFailedAt`), so a scope that keeps
  failing is named rather than silently missing. The console shows it on the Meters view and the
  tenant page, and calls it a total only when every scope is sampled, none is failing and no
  sample is older than two days.

  `HostAdmin.recordScopeStorage`, `listScopeStorage`, `listScopeStorageAttempts` and `pruneScopeStorage` are new OPTIONAL
  methods, and the phase is skipped on a host without them, so an adapter built before this
  still satisfies the interface. The meter's `storage` fields are optional for the same reason:
  a host that keeps no gauge reports none, rather than a zero.

  `VerticalClient`'s refusals now carry the raw response body (`ControlPlaneError.body`), so a
  caller can tell a vertical's JSON error envelope from a router's plain-text route miss when
  both answer 404.

### Patch Changes

- 6a81de3: Backfill the copy ledger with the per-script scope copies made before it existed. A staff route (`POST /scope-copies/backfill`) walks the admin log page by page, a dry run unless told otherwise. It derives where each scope's data lived from that scope's own rows: the serving scripts it was pinned to, the versions it was bound to while unpinned, the `prod` version its slug was born into, and, for a fork, its source's route at that moment. Each such script the ledger does not yet name is recorded as `retained` and audited as `backfillScopeCopy`, so reap and erasure reach it. A dry run reads no store; a real run reads only a derived home's metadata, and nothing wipes or deletes. What cannot be derived (including a birth whose slug changed in the 15 minutes before its directory row was written), or a script no deployment answers for, is reported as a failure and recorded in the ops log, and is never marked clean. Subjects erased in a scope before its copies were recorded are reported on every run. Once a move's own ledger entry for the same script settles, the backfilled entry settles with it.
- Updated dependencies [6a81de3]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0
  - @substrat-run/kernel@0.142.0

## 0.141.0

### Patch Changes

- 018fdec: The contract suites now accept vitest 4 and 5 as well as 3, and `defineScopeDO`'s return type now carries its env (`DurableObject<ScopeDoEnv>`). A new scaffold installs vitest 5, and `pnpm test:ui` is opened at the tokenised URL vitest prints rather than redirected to.
- 6a05977: Track per-script scope copies in a directory ledger before any are written, through confirmed carries, adopts and rebinds; retry fenced cleanup, and drain recorded copies during reap. Coordinate subject redaction across recorded copies before destroying its key. A copy move whose request died is settled by the scheduled sweep once its lease runs out, so it no longer blocks erasure or reap. A destination restore carries the move's lease and refuses itself once it has run out. After a confirmed adopt-serving or cross-lineage rebind, the copy left in the old script is deleted by the sweep, under the same fence as a carry's source; take a snapshot first to keep a way back.
- a7c6652: Hold schedule cadence, freshness checks, executor retries, jobs, and connector dispatch while a scope or its tenant is suspended. Due work resumes after reactivation.
- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
- Updated dependencies [6a05977]
  - @substrat-run/contracts@0.141.0
  - @substrat-run/kernel@0.141.0

## 0.140.0

### Minor Changes

- 35dc72e: An executor handler can now attribute its writes to a person from the `admin` it is handed (#2069). `HostAdmin.attributed(onBehalfOf)` returns the same admin with `onBehalfOf` added, and it keeps everything that admin already carries. For a handler's `admin`, that includes its event. Rows written through it name the person and the `causedBy` event, so the K-22 join between a scope's half of the audit trail and the directory's holds without the handler passing the event again. A view of a view keeps the inner view's cause. Both adapters implement it.

  The membership executor now attributes this way and no longer makes a view of the host. Before this change, an executor that attributed through `host.attributed(onBehalfOf)` had to repeat `{ causedBy: event.id }`, and if it left that out, its rows were written with a NULL `causedBy` and nothing failed.

  The `{ causedBy }` option on `ScopeHost.attributed`, added in #2055, is now deprecated. It still works, and the membership executor uses it as a fallback on a host whose handed admin has no `attributed` (an adapter at 0.139), so rows written there still name both the person and the event. `ScopeHost.attributed(onBehalfOf)` without it is unchanged and not deprecated.

  `@substrat-run/contract-tests`: `causedByContractSuite` now covers attributing from a handed admin through every door (executor, in-process connector, routed `dispatchConnector`), a view of a view, and the host's own admin attributed with no cause. `membershipExecutorContractSuite`'s interceptor now wraps the admin handed to each executor (through `registerExecutor`) instead of `host.attributed`.

- 32df62b: An owner hand-over or a dashboard member change no longer loses its outcome row without a trace (#2064). Both routes now run through one helper, `auditedChange`, which writes the intent, calls the vertical, then writes the outcome.

  - **A refusal or failure whose row cannot be written:** the caller still gets the vertical's own status, and the missing row is logged as `audit-outcome-unrecorded` with the operation id.
  - **A change that went through but whose `applied` row cannot be written:** the answer is a success that carries `auditWarning`, with the result. An invite keeps its accept link. Before, the hand-over answered `500` and a member change threw. Every answer, refusals included, now carries `operationId`, the `AuditedAnswer` shape in contracts.
  - **The vertical call** has a 60 s deadline (`AUDITED_CALL_DEADLINE_MS`). Past it the answer is `504`, audited `failed`.

  `HostAdmin.settleUnrecordedOutcome` closes an intent left without an outcome. In one transaction, and only if no outcome exists by then, it writes an `unknown` row and an ops-failure row for the staff digest. The control plane's scheduled pass calls it through `settleUnrecordedOutcomes` for intents over an hour old. The pass refuses a grace window that does not exceed the call deadline. A real outcome recorded later supersedes `unknown`. `ownerTransferAudit` and `memberChangeAudit` accept the new `unknown` phase. `AUDIT_ERROR_MAX` replaces `OWNER_TRANSFER_AUDIT_ERROR_MAX`, which stays as a deprecated alias. The deadline covers the whole exchange, so a body the vertical stalls ends at it too. Every reader resolves an operation by priority, not by row order: a real outcome beats `unknown`, and two real outcomes read `conflicting`, which is logged. An operation is its action, operation id, tenant and scope, so the same id in two scopes is two operations. Readers find an operation's rows through `HostAdmin.auditedOperations`: one bounded, batched read through a new index on the admin log's operation id, in both adapters. Every admin-log index now comes from one kernel script (`ADMIN_LOG_INDEXES_SQL`), which the legacy `tenant_id` rebuild runs again after its rename. That rebuild used to drop every index on the table. `GET /admin-log` gives each audited row an `audited` field (`operationId`, the effective `outcome`, and `superseded` on an `unknown` a real outcome beat) beside the raw row. The staff digest leaves out an `unknown` that a real outcome has superseded, found through the ops-failure row's `reference`, which now holds the operation id. An audit operation id must be well-formed text (`auditOperationId`, `isWellFormedText`): `ownerTransferAudit` and `memberChangeAudit` refuse an id holding a lone UTF-16 surrogate.

- 6154fd9: An operation can now send email as part of its own transaction (#2102). `requestEmail(ctx, mail)` writes the send as a platform intent. If the operation fails, nothing is sent. Once it commits, the platform sends the mail, as the platform's address or through the tenant mailbox that covers `from`, exactly as the relay routes it. A throttled or failing provider is retried, waiting as long as the provider's `Retry-After` asks, and the result comes back as an event the vertical can consume: `email.sent` (with the provider's message id when it gives one), `email.refused`, or `email.dead-lettered` after 10 transient failures. Each event names the request id `requestEmail` returned. It is written on the `about` entity when the mail names one. Passing the recipient's `subjectId` classifies the queued send, so a subject erasure cancels it and removes the address and message. The synchronous relay is unchanged and stays for code with no operation around it.

  `@substrat-run/contracts`: `SEND_EMAIL_KIND`, `sendEmailRequest`, the three outcome event types (kernel-authored, so `ctx.emit` refuses them), `emailOutcomePayload`, and `platformOutcomeEvent`, the one shape a settle may write.

  `@substrat-run/kernel`: `requestEmail`, and `settlePlatformRequestIn`, the settle both adapters now share. A settle may carry one outcome event. It is written in the settle's transaction, and only when that settle moves the row out of `pending`. `MailSendResult` gains an optional `messageId`, and `MailSender.send` documents the error contract the retry reads: a numeric `status`, and `retryAfter` in seconds.

  `@substrat-run/adapter-sqlite`, `@substrat-run/adapter-cloudflare`: `settlePlatformRequest` accepts `event` and dispatches it to the scope's consumers. The Durable Object takes it through a new `settlePlatformRequestWithEvent` verb, so a settle without an event still reaches an older DO class.

  `@substrat-run/control-plane-api`: `sendEmailHandler` for the drain. A handler may return `deferred` (not tried, no attempt counted), and an outcome's `event` is passed to the settle.

  `@substrat-run/vertical-host`: the settle route accepts the event.

  `@substrat-run/contract-tests`: the evented settle is in the scope-host contract.

  `@substrat-run/adapter-email`: `SendResult.messageId`, read from Cloudflare Email Service's response.

- 6d49012: A bootstrap entity-grant shape can declare `holder: 'grantee'` (#2083). It is for a portal-style record that names no principal and can have several people on it, such as a customer or a contact.

  - Whoever holds a live key of the shape on an entity of that type counts as given the shape there. The backfill marks those people as holders, so a key the shape gains later reaches them too. A person whose only key there was revoked is not marked.
  - The kernel enforces this: from the first reconcile that carries the declaration, `ctx.grant` refuses every key of the shape on that entity type with `permission_denied`. Only `grantEntityShape` / `grantEntityShapeLocal` can mint those keys, and other keys on the same type can still be shared. A reconcile whose registry drops the declaration lifts the refusal.
  - A tuple written before that first reconcile can't be told apart. Declaring `'grantee'` therefore marks every current holder of any key of the shape on that type, however they got it. `PERMISSIONS.md` §4 says so in the shape's row.
  - The starter template's portal grant is now a bootstrap shape with `holder: 'grantee'`. Its seed gives the shape whole on every boot and reconciles it, so a key you add to `portalPerms` reaches customers who were seeded before you added it.

- 55e6241: A key added to a declared entity-grant shape now reaches the people who already held the shape (#2071). Before this, a release that added a key to a shape such as a person's grants on their own record only reached people linked after the deploy, while `PERMISSIONS.md` listed the key as held.

  - Declare the shape `bootstrap: true` in `ENTITY_GRANTS` (`definePermissions({ entityGrants })`). Only a bootstrap shape is reconciled. A shape without the flag is a sharing shape, reached through `ctx.grant`, and is never reconciled or backfilled. The flag appears in the pushed permission registry, so it moves that vertical's permission digest once, and `PERMISSIONS.md` §4 gains a column saying which shapes are topped up.
  - Give the shape with `grantEntityShapeLocal(scopeId, principal, entity, permissions)` on a CP-less host, or `HostAdmin.grantEntityShape` on any host. You no longer grant its keys one at a time. It writes every key plus a marker that records the person as a holder of the shape on that entity.
  - There is nothing to wire. The platform's reconcile (`/internal/reconcile`: the sweep after a listed promote, and the repair route) reads the shapes from the reviewed registry of the version it reaches, the same object the permission digest covers, and sends them in the body. `mountPlatformSurface` forwards only those. A vertical's code cannot name shapes of its own, so what is topped up is exactly what a promote acknowledged. Each holder gets the keys the shape gained. A first-install provision carries none: nobody holds a shape yet. `HostAdmin.reconcileEntityGrantShapes` runs the same reconcile on demand. It works in passes of 500 holders per scope transaction, so a large scope is never held in one long transaction.
  - A key revoked from that person on that entity is never granted back, and a key dropped from the shape is never removed. Someone who was `ctx.grant`ed one key of the shape is not a holder and is not topped up.
  - People granted before markers existed are found by provenance, never by which keys they hold. Declare `holder` on the shape: `'self'` when the entity id is the principal id, or `{ table, idColumn, principalColumn }` when your own table names the record's principal. The reconcile then marks each person on their own record when they hold a key of the shape there. A grant delegated on someone else's record is never marked. A bootstrap shape without `holder` gets no backfill: only people given it with the shape grant from then on are holders. The backfill runs in the same bounded passes as the top-up.
  - `batch` must be an integer from 1 to 5000. Anything else is refused with `validation_failed`.
  - Each person topped up is an `entity.grants-topped-up` event on the entity: `{ entity, principal, added }`, written by `@substrat-run/kernel`, with no operation and no authorization. The admin log records `grantEntityShape`, and `reconcileEntityGrantShapes` when a reconcile changed anything.
  - **`ctx.revoke` now tombstones instead of deleting** (K-21). The row stays with `revoked_at` set, the checker skips it, and it stays readable as evidence. `ctx.grant` over a tombstone grants again. A module that counted `_substrat_tuples` rows to answer "is this shared" must add `revoked_at IS NULL`. A scope's dump keeps revoked grants, so it grows by one row per revoke.

- 13a2067: A key dropped from a declared entity-grant shape can now be taken back from the people who already hold it (#2082). Until now the reconcile only added keys: a key removed from a bootstrap shape stayed with every existing holder, while `PERMISSIONS.md` showed the shape without it.

  - To take a key back, list it in the shape's `retired` in `ENTITY_GRANTS`, for example `{ entityType: 'employee', permissions: [...], bootstrap: true, retired: ['expense:submit'] }`. At the next reconcile, every person holding the shape on an entity of that type has that key's row there tombstoned (K-21, never deleted). It runs once per scope, in the reconcile's existing bounded passes and transactions, and each person it touches gets one kernel-authored `entity.grants-retired` event on the entity: `{ entity, principal, removed }`. `HostAdmin.reconcileEntityGrantShapes` now returns `{ toppedUp, retired }`.
  - **One tuple is one authority.** A direct `ctx.grant` of the same key to the same person on the same entity is the same row, so it is taken back too. The key held any other way stays: through a role, a grant on a parent, a grant on another entity, or by someone who is not a holder of the shape.
  - **Putting a key back reaches only new holders.** After a retirement, a key returned to `permissions` reaches only people given the shape from then on. The top-up never grants a tombstoned key again, and a retirement leaves a tombstone. Returning the key does end that retirement, so a later release can retire it again.
  - `retired` is allowed only on a bootstrap shape, never for a key the shape still grants, and never twice. Both `definePermissions`' registry and the push refuse anything else. It appears in the pushed permission registry, so declaring it moves that vertical's permission digest and needs a promote acknowledgement. A vertical that retires nothing keeps its digest.
  - The promote diff (dashboard, console and `substrat promote`) shows each retired key as "existing holders lose K, including any direct grant of K on the same entity". It shows a key dropped without retiring it as "existing holders keep K". `PERMISSIONS.md` §4 gains a column for retired keys, only in a vertical that declares one.

- 100b47c: A vertical can declare where its scope lifecycle is held: `"lifecycle": "router"` in package.json's `substrat` block. A vertical built on `@substrat-run/vertical-host` leaves it out and keeps receiving each scope's lifecycle at `/internal/lifecycle`. A deployment that serves its own `/internal/*` surface and does no work a request did not start declares `router`: the router's refusal of a held scope's requests is then the whole hold, and the platform delivers that vertical's scopes no lifecycle and does not ask them for a tenant record.

  `substrat push` carries the field in the deploy manifest (`lifecycleHold` in contracts), the control plane stores it on the vertical's registry row beside `sendsEmail` and refreshes it on every push, and the lifecycle delivery's targets leave those scopes out. The auth-server declares it. Before this, every lifecycle delivery to it answered 501, and since the heal began asking every served scope for its tenant record, each pass wrote an ops failure for each of its scopes.

- e5bd928: Connectors can now finish their own credential on the platform side, and serve a public certificate (#2100).

  `@substrat-run/control-plane-api`: a `ConnectionInspector` may declare `prepareCandidate(candidate, previous)`. The connection upsert runs it before the connect-time probe, so the probe checks exactly what gets stored, and on a rotation it receives the live connection's secret. A provider can therefore generate part of a credential where it is sealed (the Microsoft 365 connector generates a per-connection keypair there) and keep it when someone edits the other fields. An expiry it returns lands on the connection unless the caller named one, and `null` clears the one the connection held (the Microsoft 365 connector returns it when a certificate is replaced by a client secret). The relay looks the preparation up per provider before it opens the live credential, so a provider without one rotates even when the old secret no longer opens. The upsert now looks up the live connection before probing rather than after, with no change in behaviour for providers that declare no preparation. A new `GET /tenants/:t/connections/:id/certificate` route serves the public certificate a connection signs in with, through the inspector's new `certificate`, and answers 404 when the connection has none.

  `@substrat-run/contracts`: `connectionCertificate` gives that route's shape: `pem`, the `thumbprint` as the provider's own console shows it, and `notAfter`.

  `@substrat-run/kernel`: `HostAdmin.updateConnectionSecret` takes `null` for `expiresAt`, which clears the connection's expiry. Omitting it still keeps the current one. Both adapters implement it, and the contract suite holds them to it.

- a1f40e5: Tenant admins can choose the target scope for a calling app's peer calls when their tenant runs multiple instances of one vertical. The directory keeps the choice per caller scope and target vertical; both synchronous and queued calls resolve through it at execution. A suspended target resumes when restored; an archived or deleted target requires a new choice. A foreign scope cannot become a target. The dashboard offers the picker and the console shows existing choices.
- 0e3d406: - kernel: `checkedWithin(entity, permission)` narrows a live read to one root, gated by the subscriber's own check on that root rather than on each row. The check runs at the handshake (`403`, `x-substrat-live: forbidden`) and again on every pass that has something beneath the root to announce. A withdrawn grant, or a root moved out of the grant's reach, closes the socket before anything is sent. Frames are bare nudges, as for `vouchedWithin`. Use it whenever there is a grant to check; `vouchedWithin` stays for a subscriber with none.
  - adapter-cloudflare: the scope's fan-out honours `checkedWithin`, asking each socket's gate at most once per pass and only when a row beneath its root is about to be announced.
  - kernel: `subscribe` takes `expiresAt`, the instant the caller's credential ends. The scope refuses a handshake past it and closes the socket (`1008`) on its first pass past it, before sending anything, or at its own alarm on a scope nobody writes to. An expired socket never counts against a principal's socket limit. One principal may hold `LIVE_SOCKETS_PER_PRINCIPAL` (8) sockets on a scope; the next is closed `LIVE_CLOSE.tooMany` (`4429`), which a client should read as "poll". A `checkedWithin` gate is asked once per principal and root per pass, however many sockets share it.
  - oidc-rp: `verifySessionEnvelope` returns a session's user and its expiry.
  - vertical-auth: `AuthSubject.expiresAt` carries a session cookie's or a bearer's `exp`.
  - contracts: `LiveRefusal` gains `'forbidden'`.
  - ticket0: the portal's conversation view keeps itself current. A staff reply now shows up without a reload, pushed over `GET /api/conversations/:id/live` where the desk can push, and polled every 10s where it cannot. A live socket now closes when the session that opened it ends, and signing out ends every feed the page holds.
- 5405401: A subject erasure now reaches a vertical's own tables (#2068). Before this, `shredSubject` redacted events and destroyed the subject's key, but left the rows in a module's own tables as they were.

  - Declare whose rows an entity holds beside its `erasable` fields: `erasure: { subjects: ['author_id'] }`. The erasure blanks those fields (NULL where the field allows it, `''` otherwise) on every row where a subject column equals the erased id. `erasure: { subjects, mode: 'delete' }` removes the row instead. The model refuses a blank that a column would reject, or that would collide on a `key`.
  - For a link the row does not hold itself, declare `erasure: { mode: 'custom' }` and register `onSubjectErased(ctx, { subjectId })` on the module. The hook is synchronous. Its `ctx.sql` can only reach the module's own tables and run `SELECT`, `UPDATE`, `DELETE` and `INSERT`. It must be safe to run twice.
  - The rows, the events and the key are erased in one transaction. If a hook throws, reaches outside its tables or returns a promise, nothing is erased, no receipt is written, and the erasure can be run again.
  - Search indexes over the erased columns drop the words from their stored data, not only from results.
  - The erasure receipt adds `verticalRows`, `hookRows` and `unreachedEntities`. The last one names every entity with `erasable` fields that declares no `erasure`, and `pnpm lint:model` warns on the same entities.
  - On Cloudflare, an erasure is refused, with the key untouched, while the scope runs a vertical built before this change. Redeploy it, then run the erasure again.

- 655141a: The schedule and peer kill switches (`revokeFromSystem`, `restoreToSystem`, `revokeFromPeer`, `restoreToPeer`) no longer drop a refused or failed outcome row without a trace (#2089). Both adapters used to write that row best-effort and discard the error. The audit now works the way #2064 made the owner hand-over and member changes work:

  - **A refused or failed switch whose outcome row cannot be written** still answers with its own error (`not_found`, `conflict` and so on). The missing row is logged as `audit-outcome-unrecorded`, with the flow (`system-switch` or `peer-switch`) and the operation id.
  - **A switch that moved but whose `applied` row cannot be written** answers success with `auditWarning`, beside the position it moved to. Before, it threw the log's error even though the switch had moved. `systemSwitchResult` and `peerSwitchResult` carry the optional `auditWarning`.
  - **The scheduled settle closes these intents too.** The four switch actions are in `AUDITED_CHANGE_ACTIONS`, so `settleUnrecordedOutcomes` writes an `unknown` row (the intent's own fields, plus why) and an ops-failure row for each one left without an outcome. `GET /admin-log` gives their rows the `audited` field. The switch history counts only `applied` rows, so an `unknown` row moves no recorded position.
  - **A delegated switch call is bounded.** `VerticalClient.systemSwitch`, `peerSwitch` and `switchFence` run under `AUDITED_CALL_DEADLINE_MS` (60 s), the deadline the settle's one-hour grace is built to outlast. Past it the call is aborted and answered `504`, and the switch is audited `failed`. A `504` does not prove the switch stayed still, so its position should be read before retrying.
  - **The console's Schedules card and the dashboard's Peers panel show the warning.** A switch that moved but went unrecorded shows that it was made, that it could not be recorded, and that there is nothing to redo.

  The outcome write is one kernel helper, `recordAuditOutcome`, used by the control plane's `auditedChange` and by both adapters' switch paths. The kernel also exports `UNRECORDED_OUTCOME_LOG`, `auditWarningOf` and `SWITCH_ACTIONS`. `auditOperationId` and `isWellFormedText` moved to the contracts' id module and are still exported from the package root. The `operationId` of `systemSwitchResult`, `peerSwitchResult` and `systemSwitchRecord` is now an `auditOperationId`: a well-formed string. `peerContractSuite` and `systemSwitchContractSuite` take a fixture with `refuseAdminRows`, built from the exported `adminRowFaultSql`.

- f1290ea: The trash is now held by the host, and a trashed entity can be purged after a declared horizon (#119).

  - **The host refuses an operation on a trashed entity.** An operation whose check is `permission: { entity, idFrom }` over an entity that declares `trash` is refused on a trashed one before its guards and handler run. A caller holding the operation's key gets `not_found`. A caller without it gets the same `permission_denied` an active entity gives them, so the bin cannot be probed. Archived entities are never refused.
    - Opt in per operation with `trashed: 'admits'` (a restore, a read of the bin) or `trashed: 'purges'` (the entity's one permanent delete, whose input must be a strict object holding the id and nothing else). The compiler allows either only on an `idFrom` check over an entity that declares `trash`.
    - The host derives which entity each operation addresses from your declarations: `operationInputsOf(ops)` now records the declared surface of the map it returns. A module that declares a trashable entity must pass that map as returned (not a copy or a hand-built one), with every operation it binds declared, or it no longer registers. The map is frozen.
    - An operation whose check is `resolved` in the handler is not refused by the host; keep its `ctx.entityState` check. `trashRefusalGapsOf(ops, entities)` names them, and `lint:model` prints a warning for each.
  - **`ctx.link` refuses a trashed parent**, and `ctx.relink` a trashed `to`, with `not_found` — the same refusal a missing parent of a trashable type now gets, so the two cannot be told apart. An archived parent is allowed, and a child can still be moved out from under a trashed `from`.
  - **Purge horizon.** Declare `trash: { permission, purgeAfterDays }` and spread `schedules: purgeSchedulesOf(ops, entities)` into your manifest. Every hour, the platform runs your `trashed: 'purges'` operation as the module's system principal on each entity that has been in the trash longer than the horizon, one entity per transaction and up to 50 per pass.
    - Each purge re-checks inside its transaction that the entity is still due, so a restore always wins.
    - A failed purge leaves that entity in the trash for the next pass.
    - A preview or fork never purges, a suspended scope or tenant does not purge, and the kill switch (`revokeFromSystem`) stops purging on a scope. The scope re-checks the holds it records before and during each purge. On a directory-backed host that is the kill switch, and the platform's coordinator enforces the lifecycle, copy and tenant holds.
    - The system principal's purge key is refused to it on every other call.
  - **`SqliteScopeHost`: one process owns a `dir`.** Hosts in one process may share a directory; a host in another process is now refused with `conflict` (reason `host_dir_in_use`) while the first process has it open. The lock is released when the process's last host closes, or when the process exits.
    - The events about a purged entity stay. Registration refuses a horizon without its schedule, and a purge schedule that runs any other operation.
    - The kernel derives a partial index on `_substrat_trashed_at` for each entity with a horizon.
  - Purge authority comes only from the platform's own sweep. The cutoff is computed by the host from its clock and the horizon, and an invoke that tries to supply one is refused `validation_failed`.
  - `entityTrashContractSuite` holds both adapters to all of the above.

- ced5130: A vertical can mint a shareable provider connect link (connections.md §3.5.4). `requestConnectUrl` serves the person in front of the vertical, who clicks within fifteen minutes. A bookkeeping bureau also has to get each client company's own Fortnox administrator to approve, and that person opens a mailed link days later with no account anywhere.

  - `mintConnectLink`, `listConnectLinks` and `revokeConnectLink` (vertical-host) call the new `/internal/connections/connect-links`, `…/list` and `…/revoke` relays, behind the vertical's own `ctx.check` as for `requestConnectUrl`. A link lives 7 days by default and 30 at most. The 15-minute limit on `requestConnectUrl` is unchanged.
  - The link is a row the platform holds in the directory, `_substrat_connect_links`, beside the connections. The consent callback spends it before storing the credential, so it connects once. Revoking it stops the URL working. If the store fails, the link is put back so it can be opened again. List and revoke name links by id: `listConnectLinks` takes the `linkIds` your mints returned (1 to 100) and answers only those that belong to the calling scope, so keep each link's id on your own row.
  - `HostAdmin` gains `mintConnectLink`, `getConnectLink`, `listConnectLinks`, `revokeConnectLink`, `consumeConnectLink` and `restoreConnectLink`. Both adapters run the kernel's shared statements over the kernel's `CONNECT_LINKS_DDL`, and `connectLinkContractSuite` (contract-tests) holds each adapter to them. Every change to a link is written to the admin log, in the same transaction as the change. `listConnectLinks` accepts an `ids` filter.
  - `ConnectStateClaim` (kernel) has an optional `linkId`. A claim with a malformed one fails verification.
  - The control-plane API adds tenant routes under `/tenants/:t/connect-links` (list, read, consume, restore, revoke). A tenant credential can reach them.

### Patch Changes

- 7b15101: Add `ctx.grantedEntities(permission, entityType, page)` (#2108). It pages checked entity ids from direct and org grants, following live parent edges to the checker's depth limit. Node grants return `all`; capability callers return an explicit `incomplete` result. A reverse tuple index supports bounded parent traversal. The shop uses complete grant pages to narrow its account read and portal order walk, retaining checked fallbacks when enumeration cannot finish within its local cap.
- 72f8e92: The replay lever (`HostAdmin.moveImportCursor`) no longer loses an outcome row without a trace (#2114). Its outcome rows now go through `recordAuditOutcome` in both adapters, as the kill switches' do.

  - **A failed move whose `failed` row cannot be written:** the caller still gets the move's own error, and the missing row is logged as `audit-outcome-unrecorded` (flow `import-cursor`) with the replay id. Before, the write error was discarded silently.
  - **An applied move whose `applied` row cannot be written:** the answer is the move, with a new optional `auditWarning` on `ImportCursorMoved`. Before, the call threw after the watermark had already moved.

  The lever's admin-log rows now carry `operationId` (the same value as `replayId`), and `moveImportCursor` joins `AUDITED_CHANGE_ACTIONS`, so the scheduled settle closes an intent left without an outcome as `unknown`, with an ops-failure row for the staff digest. A lever row written before this release has no `operationId` and is passed over, as any such row is.

- b180d3e: A scope no longer skips a migration whose SQL differs from the one it already applied under the same version (#2066). The migration journal (`_substrat_migrations`) gains a `sql_digest` column on both adapters: the SHA-256 of the exact SQL that ran. Existing scopes get the column on their next wake.

  When a module's authored migration is already applied with a different digest, the scope fails closed the way it does for a migration that throws. The error names the module, the version and both digests, and the directory records it as the scope's migration failure. To recover, rebuild the scope or restore it to a dump taken before the other SQL ran. Re-numbering the migration does not help, because the scope still holds the other SQL under the old version.

  A journal row applied before the column carries the mark `legacy` instead of a digest, and is accepted; it is never backfilled with one. A trigger on the journal refuses any row written or rewritten without a digest, so an instance still on an older release fails its migration loudly instead of recording one, and a restore whose dump carries a NULL digest is refused (a dump exported before the column restores as `legacy`). A dump whose journal DDL and columns disagree about `sql_digest` is refused. Migration SQL may not name the journal, and an authored migration may not write the spine at all (no write, DDL or same-named TEMP object on any `_substrat_*` table), except four shipped, reviewed ticket0 migrations, allowed by their exact digest. Kernel-derived DDL (search, list and archive/trash migrations) is versioned by its declaration and is not held to its digest, so a kernel release that changes how it writes the same declaration does not fail scopes closed.

  The kernel exports `migrationDigest`, `migrationSteps`, `planMigrations`, `migrationDivergence`, `migrationFailedError`, `assertMigrationSql`, `assertJournalDumpCoherent`, `assertNoJournalSql` and the journal fence and legacy-mark statements, which both adapters plan their migration pass through. `@substrat-run/contract-tests` adds `migrationDigestContractSuite`.

- 07388df: An authored migration that rebuilds a table (#2090) no longer strips what the kernel derived onto it: the archive/trash guard, the list indexes, the search index. SQLite's create-copy-rename rebuild drops a table's triggers and indexes, and the migrations that derived them never run again. After the last migration of a pass, the kernel now puts back the guard triggers, the derived list indexes and the search index triggers, and rebuilds that search index. Without the search triggers, text rewritten or deleted afterwards, by subject erasure among others, stayed searchable. A migration that drops `_substrat_archived_at` or `_substrat_trashed_at` rolls back instead, and the scope fails closed naming that migration. A scope stripped before this release is repaired on its next wake or `migrateScope`, and a derived object is judged by its exact definition, not its name. A module's runtime DDL through `ctx.sql` gets the same repair before its operation commits, on any scope with a derived index, not only one with archive/trash state. A `ctx.sql` call that changes the schema now runs one statement at a time through the shared statement splitter, with comments blanked and the repair after each schema change. A multi-statement call of that kind may not bind parameters. Comment blanking means a table a module creates with comments at runtime can later drop its last column on a Durable Object. A restore whose dump lacks a state column its own journal says it has is refused, and the load rolls back.
- ae80b0d: `pageVisible` no longer hands a caller the position of a row it may not see (#2073). It used to return the cursor of the last row it EXAMINED, and a cursor carries its row's id and sort value, so a per-row-filtered read with `limit: 1` told a caller the id and sort value of every row the check refused. Every portal walk and the scaffold template used it.

  It now walks on past refused rows until it has `limit` visible ones or reaches the end, and mints the cursor from the last visible row of a full page. One call reads at most `VISIBLE_SCAN_BUDGET` (2 000) rows. A page that stops short of `limit`, at the end or at the budget, answers the same way: the visible rows it found and a null cursor. So a short page now ends the walk, which is `pageOf`'s rule again. The cost: a caller whose next visible row lies more than the budget past their previous one never reaches it, and is told the walk ended. A sealed continuation that carries the walk on without revealing a position is #2074.

  `pageVisible` reads in batches of `max(limit, VISIBLE_BATCH)` (64), so a sparse walk costs about `budget / 64` reads rather than one per refused row. A page may now carry each row's own cursor as `rowCursors`, aligned with `entries`, when the read is asked for it with `rowCursors: true`: `pageOf`, `countedPageOf`, `mapPage` (by index, so rows that map to equal values keep their own) and `ctx.page` on both adapters. `pageVisible` asks for them. When its page fills partway through a batch, it reads that visible row's cursor off the same response, so it survives an RPC and no concurrent write can change it. A fetch that returns no `rowCursors` ends the walk at that row with a null cursor, as a short page does. It is never read a second time. Pass the walk's params on (`{ ...input, ...p }`) and that never happens. An ordinary page is unchanged.

  `pageVisible` never returns `rowCursors`, and no external caller ever sees or sets them. `@substrat-run/vertical-host` adds one door, `wire.ts`, and every external transport goes through it: the HTTP mount (paged and whole), MCP, a peer vertical's call, the connector write-back and the exported-events read.

  - `externalInput` drops a caller's `rowCursors` flag.
  - `externalJson` is `c.json` with a `JSON.stringify` replacer that scrubs every PAGE in the result (an `entries` array and a `nextCursor` key) of its `rowCursors`, at any depth. It is one serialisation, so what is scrubbed is exactly what reaches the wire: repeated references, class instances and `toJSON` included. A `rowCursors` property on anything that is not a page, such as a domain field or an opaque record, is left as it is.
  - `externalResult` is the same scrub as a round trip, for MCP's structured content.

  Contracts exports the replacer pieces: `ROW_CURSORS_KEY`, `rowCursorsReplacer`, `serializeWithoutRowCursors` and `withoutRowCursors`. The scaffold template's hand-written `/api/invoke` route goes through the same door, so a scaffolded vertical starts with it. A vertical's own `respond` envelope is handed the result untouched, as before. `rowCursors` travel only inside a scope and over the host↔scope `invoke`.

  `pageVisible` grows two optional parts. The test may be `{ batch }`, one verdict per row for a whole batch, for a proof cheaper asked of a set. A fourth `options` argument takes `scanBudget`. `fetch` may now be async.

  `@substrat-run/contract-tests`: the `ctx.page` suite now asserts three things on every adapter. Each row's `rowCursors` entry resumes the walk right after that row, on a tied sort and on a counted page. An ordinary page carries none. A host-side `pageVisible` walk across invokes, with rows written between calls, neither leaks a refused row's position nor skips a visible row.

  `ctx.pageTrashed` is now this same walk with the declared trash key as its check, so the two cannot drift apart. `TRASH_SCAN_BUDGET` is `VISIBLE_SCAN_BUDGET`. The scaffold template's comment on its portal walk says what the walk now does.

- Updated dependencies [35dc72e]
- Updated dependencies [32df62b]
- Updated dependencies [6154fd9]
- Updated dependencies [6d49012]
- Updated dependencies [55e6241]
- Updated dependencies [13a2067]
- Updated dependencies [7b15101]
- Updated dependencies [72f8e92]
- Updated dependencies [100b47c]
- Updated dependencies [d42bb2b]
- Updated dependencies [e5bd928]
- Updated dependencies [b180d3e]
- Updated dependencies [07388df]
- Updated dependencies [ae80b0d]
- Updated dependencies [a1f40e5]
- Updated dependencies [0e3d406]
- Updated dependencies [fed1f3c]
- Updated dependencies [5405401]
- Updated dependencies [655141a]
- Updated dependencies [f1290ea]
- Updated dependencies [ced5130]
  - @substrat-run/kernel@0.140.0
  - @substrat-run/contracts@0.140.0

## 0.139.0

### Minor Changes

- d62f6fb: Attachment content search now reads PDFs, reaches attachments uploaded before extraction existed, and lets a host tighten its bounds (#1575).

  - `pdfExtractor` joins `defaultAttachmentExtractors()`, so a host already constructed with them reads PDFs with no change. It reads the text each page draws, in page order, through a font's `ToUnicode` map or its encoding (WinAnsi, MacRoman, Standard, `/Differences`). It handles classic and stream cross-references, incremental updates and object streams, and falls back to scanning for objects when the cross-reference data is unusable. It decodes Flate (with PNG predictors), LZW, ASCIIHex, ASCII85 and RunLength, with no dependency. It is written for hostile input:

    - one stream decoding past 8 MiB fails the file, and all of a file's streams stop together at `maxInflatedBytes`;
    - the cross-reference chain is followed through at most 64 sections and refused when it loops, and at most 200 000 objects are declared;
    - arrays and dictionaries, the page tree, form XObjects and object streams are each depth-bounded and cycle-checked;
    - every loop is paced against the kernel's time budget.

    An encrypted PDF records `failed` with that reason, and a scanned one, which has no text layer, records `empty`.

  - **Backfill.** An attachment uploaded before its scope had extraction has no text row, so it was never searchable. The job driver (`runDueJobs`) now starts a one-shot kernel job, `attachment-text-backfill`, in every scope that holds attachments. It queues extraction for those with no text row, `ATTACHMENT_TEXT_BACKFILL_BATCH` (200) per pass. Its run row marks the scope, so the scope is never walked again, and it never runs on a request path. The kernel exports `startAttachmentTextBackfill`, `queueAttachmentTextBackfill` and `attachmentTextBackfillJob`, which both adapters use, and `kernelJobFor`, the one place a kernel job is dispatched.
  - **`attachmentTextBounds`**, a new option on `SqliteScopeHost` and `CloudflareScopeHost`. It tightens the input ceiling, the text cap or the time budget, for example for a host whose CPU limit is under the 30 s default. `resolveAttachmentTextBounds` refuses, when the host is built, a bound that is not a positive integer or that raises a default.
  - `attachmentTextContractSuite` now takes `(options?) => fixture`, with `attachmentExtractors` and `attachmentTextBounds` in the options. Its fixture also provides `forgetAttachmentText(tenantId, scopeId)`, which returns a scope to its state before extraction. The suite holds both adapters to the bounds, the backfill, the PDF fixtures and a set of hostile PDFs (`hostilePdfs()`).
  - A scaffolded project's pinned `@substrat-run/attachment-extractors` moves with this release, so its uploads read PDFs too.

- 2a505df: An entity can now be archived and moved to the trash, each under its own permission key (#119). Declare `archive: { permission }` and/or `trash: { permission }` on the entity in your model, and the kernel adds `_substrat_archived_at` / `_substrat_trashed_at` to its table through a derived migration. Existing rows come out active, and nothing needs backfilling.

  - `ctx.archive`, `ctx.unarchive`, `ctx.trash` and `ctx.restore` check the declared key on the entity, refuse a move from the wrong state with `conflict` (`reason: 'invalid_transition'`), and emit `entity.archived` / `entity.unarchived` / `entity.trashed` / `entity.restored`. A restore returns an entity to the state it was trashed from, so an archived entity comes back archived.
  - `ctx.page` and `ctx.search` leave archived and trashed rows out by default. Pass `view: 'archived'` to read the archive. The trash is read with `ctx.pageTrashed` / `ctx.searchTrashed`, which check the trash key on every row.
  - `ctx.entityState(ref)` answers `active`, `archived`, `trashed` or `null`, for a handler's own get-by-id.
  - An archivable entity's list indexes become partial, one per view, so a large archive does not slow the active list.
  - `ctx.sql` now refuses a write that names a `_substrat_*` column, as it already refused one that targets a `_substrat_*` table. Reads stay allowed.

- ec25a00: Findings with a lifecycle (#1748): a tenant-scoped inbox of anomalies, triaged like email.

  - A finding is one per (tenant, kind, subject), in a new directory table `_substrat_findings` (`FINDINGS_DDL`, kernel-owned, so both adapters run the same statements). Kinds: `recurring` (a tenant's own ops failures on one `_substrat_issues` fingerprint), `invariant` (a failed scheduled run) and `drift` (a freshness expectation judged stale). Each is opened on write by `recordOpsFailure` / `recordSweepRun` themselves: no cron, no scan, one indexed rule lookup and one upsert per occurrence. A replayed drain the sweep record ignores is not counted again.
  - Statuses `open`, `acked`, `resolved`, `suppressed`, with a `regressed` flag; the issue statuses map 1:1 (new → open, regressed → open + regressed, resolved → resolved, ignored → suppressed). A resolved finding seen again reopens `regressed`, and when it came back under a version other than the one it was resolved under, that version is its `likelyCause`.
  - A finding carries the tenant's own count, versions and scope, an `evidence` reference to where its rows are read, and the codes seen — never the evidence's free text, and never the fleet count of a fingerprint it shares with other tenants.
  - `HostAdmin.listFindings`, `setFindingStatus` (acknowledge / resolve / reopen, keyed on the tenant), `createFindingRule` / `revokeFindingRule` / `listFindingRules`. A suppress rule names at least one of kind, operation, code or subject and expires within `FINDING_RULE_MAX_DAYS` (90); covered occurrences are still counted. Every mutation is audited (`setFindingStatus`, `createFindingRule`, `revokeFindingRule`).
  - `HostAdmin.pruneFindings(actor, limit)`, run by the platform sweep as its own `findings` phase: an open or acked finding quiet for `FINDING_RETENTION_DAYS` is resolved as `stale`, with a `resolveStaleFinding` audit row written in the same unit, rather than deleted; resolved and suppressed findings are deleted once both their last occurrence and their last resolve are past the horizon, and expired rules once their expiry is. `PlatformSweepReport.findings` carries what it did. A tenant reap clears a tenant's findings and rules.
  - Control plane: `GET /findings` (staff read the fleet; a tenant credential its own tenant), `PUT /tenants/:t/findings/:id/status`, and `GET`/`POST /tenants/:t/finding-rules`, `DELETE /tenants/:t/finding-rules/:id`, path-pinned for the tenant credential and absent for builders.
  - Dashboard: `GET /api/findings`, `PUT /api/findings/:id/status`, and `GET`/`POST /api/findings/rules`, `DELETE /api/findings/rules/:id`, each asking the person first. Two new permission keys: `dashboard:read-findings` (owner, admin, member, viewer) and `dashboard:manage-findings` (owner, admin, member). Existing teams receive them through the role reconcile.
  - `findingsContractSuite` holds both adapters to it.

- 4a14c92: The membership executor can join the org an invitation names (#2047). Mount it with `registerMembershipExecutor(host, { actor, orgs: 'join' })`. An add then joins the org and a removal takes the person out of it, in the same directory unit as the role. Both are bounded by the inviter's or remover's own live membership of that org. A member holds everything the org confers, including its grants in each scope's own store, so that is the whole bound. A tenant admin who is not a member of the org cannot invite into it. The joiner's membership expires no later than the inviter's own. The default (`orgs: 'ignore'`) is unchanged: role only.

  `HostAdmin.applyMembership` takes an optional `orgId` and can refuse with `unknownOrg` or `notMember`. `HostAdmin.addMember` takes an optional `{ expiresAt }`, and `listMembers` reports each membership's `expiresAt`. The kernel exports `liveOrgMembership` and `joinedMembershipExpiry`.

- 48bf765: An installed vertical's members can be managed from the dashboard (#1150): listed, invited, moved between roles and removed. Every change is bounded by what the signed-in person holds in the vertical's own scope (§5.1, K-21), asked in the scope task that writes it.

  - Three scope-host verbs on both adapters, held by the permission contract suite: `listScopeRoleHolders(tenant, scope)` returns the live scope-level role assignments. `changeScopeRoleBounded(tenant, scope, caller, principal, from, to)` checks the caller's bound over both roles, then tombstones `from` and grants `to` in one transaction, or writes nothing. `revokeScopeRolesBounded(tenant, scope, caller, principal)` takes every scope role the principal holds, bounded over each, in one transaction. A role the tenant no longer defines confers nothing and is taken without a bound.
  - vertical-host's `mountPlatformSurface` takes an optional `members` hook and serves `GET /internal/members`, `POST /internal/members/invite`, `…/role` and `…/remove`. Without the hook all four answer `501`. The owner of record answers `409` (move it with the owner hand-over), and so does a principal holding a role outside the hook's `roles`, and a role move for someone whose invite is still open (withdraw it and invite again at the new role). A removal takes every scope role first, bounded by what the principal holds, then withdraws the open invite, then unbinds every login, so an accept of the old link afterwards finds nothing. The roster's open invites carry the roles their principal holds now beside the role they were minted at.
  - vertical-auth's `mountInviteRoutes` takes `revokeScopeRolesBounded` in place of `canAssign`: withdrawing an invite is bounded by the roles its principal holds now, asked in the scope task that takes them back, never by the role the invite row recorded at minting, and the grant goes with the row. A vertical passing `canAssign` passes `revokeScopeRolesBounded: (env, node, caller, principal) => host.revokeScopeRolesBounded(node.tenantId, node.scopeId, caller, principal)` instead.
  - vertical-auth's `membersHook({ roles, directory })` builds that hook. `mintMemberInvite` is now the one copy of what an invite is, run by both `mountInviteRoutes` and the platform route. The invite table's rows are plain functions in `@substrat-run/vertical-auth/member-directory`, which the IdentityDO delegates to, and `IdentityDO.listMemberBindings(scope)` gives the identity half of the roster.
  - control-plane-api serves `/tenants/:t/scopes/:s/members` (`GET` and `POST`), `…/members/:principal/role` and `…/members/:principal/remove`, pinned to the tenant. A change is made as the person the tenant credential was minted for (`onBehalfOf`). A credential naming nobody is refused `403`. Each change leaves `manageScopeMember` admin rows, the intent and then the outcome (`HostAdmin.recordMemberChange`).

### Patch Changes

- 98492af: An executor's event now appears in the audit trail only on the admin rows that executor writes (#2055). Both adapters used to keep the event in a field on the host, set before the handler's `await` and cleared after it. Any other admin call the host handled while the handler was suspended, a staff call included, was recorded with `causedBy` pointing at an event it had nothing to do with. This happened on SQLite and on the Cloudflare coordinator alike.

  The handler now gets an `admin` (and a connector context) bound to its own event, made as a view of the host the way `attributed` is. The host itself never carries a cause. `ScopeHost.attributed(onBehalfOf, { causedBy })` takes the event as an optional second argument, for a handler that attributes its writes to a person through the host, as the membership executor does. The kernel exports `attributedView(host, { onBehalfOf?, causedBy? }, buildAdmin)` for a host that builds such views. `attributedHost` is unchanged.

  A consumer's own emits name the event it consumed through its context now, on both adapters, rather than through a field on the scope. Within one scope this was already safe, because each adapter serializes a scope's emitting work. The cause no longer depends on that.

  `@substrat-run/contract-tests` adds `causedByContractSuite` (executor, in-process connector, routed `dispatchConnector`) and `scopeCausedByContractSuite`, with the `causedByMod` fixture whose consumer can be held mid-handler.

- Updated dependencies [d62f6fb]
- Updated dependencies [98492af]
- Updated dependencies [2a505df]
- Updated dependencies [ec25a00]
- Updated dependencies [4a14c92]
- Updated dependencies [d55b4cd]
- Updated dependencies [48bf765]
  - @substrat-run/kernel@0.139.0
  - @substrat-run/contracts@0.139.0

## 0.138.0

### Minor Changes

- 59972cb: A live read can be narrowed to one entity, and ticket0's widget is pushed to instead of polling (#1853).

  - `liveReads.subscribe` takes an optional `within`. Given an `EntityRef`, the feed carries only frames whose entity is that one or reaches it through live declared parent edges (what `ctx.link` and `ctx.relink` write). This is the walk a permission check makes, now exported as `reachesWithin`. The principal's own check still runs, so `within` only ever removes frames.
  - `within: vouchedWithin(entity, { because })` is for a subscriber with no principal of its own, after the vertical has proven it may watch `entity`. The principal's check is then not applied: the walk is the whole filter. Every frame is a `LiveNudge` (`{ kind: 'nudge', id, at }`), naming no event type and no entity. Only a value built by `vouchedWithin` reaches this mode. A look-alike object is refused when you subscribe.
  - The entity walk behind `ctx.check` now reads each distinct node once: a node reached by several paths is expanded once, at its shallowest depth. Decisions are unchanged, and a row with many parents that share an ancestor no longer re-reads that ancestor per parent.
  - On Cloudflare, each row's ancestors are walked once per post-commit pass (`ancestorsWithin`), so each socket's check is a lookup. A socket whose stored narrowing cannot be read is dropped rather than widened. A socket opened before this release stays unnarrowed.
  - `@substrat-run/vertical-host` exports `refuseNotAnUpgrade(c)` and `refuseLivePoll(c)`: the `426` and `501` a client reads as "no push here", for a vertical's own live route. `mountLiveReads` answers with them.
  - ticket0: the widget opens `GET /widget/sessions/:id/live` once it has a session and re-reads its thread on each nudge. Polling stays underneath: at the old pace with no socket, and a 60-second floor with one. The new `ticket0/widget-watch` operation proves the session token first. The feed is rooted at the visitor's session. Each public message on the session's conversation is linked under it, so internal notes, drafts and other visitors' chats send nothing.
  - ticket0: when a closed conversation's visitor writes again, their session is now relinked onto the follow-up rather than linked to both. A session therefore has one parent, its current conversation. Migration `0024` repairs sessions moved before this release and back-fills the message edges.

- 6476e71: The kernel ships the membership executor (#1184): `registerMembershipExecutor(host, { actor })` consumes the `member.add-requested` event `@substrat-run/engine-invites` emits on accept, and assigns the invited role at the tenant node. It joins no org: an org's grants can live in each scope's store, where no directory unit can bound them. It is tenant-level only (`level: 'scope'` is a type error and a refusal at run time): no single operation spans the directory and a scope store, and a scope role already has `assignScopeRoleBounded`.

  - Nothing in the payload is taken as authority. The inviter is the kernel-stamped actor of the invitation's `invites.sent` event, and the role is assigned only if that inviter still holds every permission it carries — asked early, and again inside the directory unit that writes it (`tenantCoverage`, the synchronous twin of `covers` at the tenant node), so a demotion, a lost grant or a widened role in between is not written past. One invitation, one join: the request must be the first naming it. A sender demoted or removed between send and accept is refused, and so is a request naming another tenant, a joiner other than the one who accepted, a role the invitation was not sent for, or an invitation somebody else accepted first.
  - The admin row is written by the given platform actor, `onBehalfOf` the inviter, with `causedBy` the event id: the correlation id that joins the scope's half of the trail to the directory's.
  - An executor handler receives a third argument, `ExecutorScope`: reads of the event's own scope (`history`, `covers`) that are safe from inside the handler on both adapters. On SQLite the handler runs inside the scope's actor, where the host's own reads would wait on themselves.
  - A handler may return `refuseDelivery(reason)`: the delivery is journaled terminal with `refused: <reason>`, never retried, and listed by `executorDeadLetters`. It is a return value, so module code cannot produce one.
  - `InvokeOptions.onExecutorOutcomes` reports what each executor delivery did in the call's inline post-commit tail (`delivered`, `retrying`, `refused`, `dead-lettered`, `inert`, `routed`), so a request can tell its caller the effect was refused or is pending instead of reporting success.
  - `HostAdmin.applyMembership` applies a membership change as ONE directory unit (a SQLite transaction / a synchronous ControlPlaneDO method): for an add, the removal fence, the inviter's bound, the tenant role and its audit row; for a removal, the remover's bound, the revoke, the fence and (if anything was held) its audit row.
  - A new directory table, `_substrat_membership_fences` (`MEMBERSHIP_FENCES_DDL`): every tenant-level `unassignRole` and every `removeMember` raises the person's fence in the same unit as its revoke — a no-op too, which still writes no audit row. An add is refused while the fence stands at or after `occurredAt - MEMBERSHIP_REMOVAL_SKEW_MS` (5 minutes, ties to the removal). The fence shares the request's clock domain: the SQLite host stamps it with its injected clock, and the ControlPlaneDO mints it inside its own unit; someone removed less than that before accepting a NEW invite is refused, and the invite can be resent. Carried by directory backup and restore, cleared on a tenant reap, and backfilled once from the admin log's tenant-level removals when the table is created (or a restore's dump predates it), each fence standing at the adapter's clock at that moment rather than the audit row's time, so a backlog request for someone removed by hand before this shipped stays refused.
  - `tenantCoverage(reader, tenantId, principal, required)`: the K-21 set comparison at the tenant node over a synchronous `TenantDirectoryReader`, for a check that must not yield.
  - Removal goes through the same executor: `member.remove-requested` (payload `memberRemoveRequestedPayload`, on `membershipEntity(principal)`) takes the tenant role away, bounded by the remover's own authority, asked again inside the unit. Removal wins: an add is refused when the joiner was removed after it was requested, by a later `member.remove-requested` or by the fence any tenant-level removal raises. So neither a join still retrying nor a backlog from before the executor was mounted can re-admit someone who was removed.
  - `readExecutorDelivery(ctx, { executorId, eventType, entity })` reads what an executor did with the newest such event, so a module can show the effect it asked for as it stands: `unattempted`, `retrying`, `delivered`, `refused` (with the reason) or `dead-lettered`.
  - `membershipExecutorContractSuite` holds both adapters to it: accept, redelivery, rollback, the refusals, the inline and retry-backstop paths, no-op and concurrent removals against a held add, and a change of authority while the add is held.

- d08b9b1: A declared lifecycle can now be counted on a clock. `readOperationSeries` answers how many calls made each lifecycle move per time bucket, such as how many orders were closed in each half hour, from the outbox with no new write path. A call that emitted several events about one record counts once.

  The dashboard picks the moves from the running version's declared lifecycles. It keeps an operation only when every place the declaration names it is an edge into the same state. Such an operation's calls are always that move, so the count is exact; an operation that is also merely allowed somewhere is left out.

  The read covers at most seven days and answers in one aggregate statement over the outbox's primary key, with no new index. It is exposed as the `operationSeries` platform read, through the vertical's new `/internal/operation-series` route and the control plane's `operation-series` route, and logged like every other scope read with the window and entity types only. A vertical serves the read once it is pushed on this release. `ulidFloor` joins `ulidCeiling` in the kernel.

- 921dfa3: Every `HostAdmin` refusal now carries its error code from the place it is thrown (#113), and the control plane no longer guesses a code from the message. The last fourteen message patterns in `control-plane-api`'s `mapError` are gone, so an untyped throw is always the generic 500.

  - Typed on both adapters: unknown tenant (`not_found`), tenant, org and scope slug already taken, an illegal scope transition, provisioning under an unknown or non-active tenant, an identity pool or vertical re-registered differently, a promotion that needs its permission or migration change acknowledged (`conflict`), an unknown table in the introspection read (`not_found`), the SQL console's read-only refusals (`validation_failed`, from the kernel's gate), and the scope-access gate (`conflict` for a tenant or scope that is not active, `not_found` for a scope with no tenant record). The sentences are unchanged.
  - Refusals the control plane used to answer with the generic 500 now answer their own code. These are: `setTenantStatus(…, 'reaped')` (`validation_failed`); reaping a tenant that is not deleting, or a scope that is not archived or still resolves a hostname; a hostname bound elsewhere; linking into an unregistered or foreign pool; a scope that is not migratable; and reading a reaped scope (all `conflict`). Deleting a primary as a snapshot, and enumerating tenants of a tenant-bound pool, are `forbidden`. An unknown hostname, org, identity pool or system-door module is `not_found`.
  - A refusal raised inside a Durable Object reaches the coordinator with its code. `ControlPlaneDO.reply` and the ScopeDO's `introspectTableReply`, `introspectQueryReply` and `applyProjectionReply` answer a failure as data, and the coordinator rethrows it typed. The original methods still throw, for a coordinator from before this change. The scope-gate and transition refusal records now carry a code on every refusal except a failed migration.
  - **Status changes on a vertical's own surface.** The control plane's statuses do not change. A scope-gate refusal (a tenant or scope that is not active, a scope with no tenant record) now carries a `reason` (`SCOPE_GATE_REASONS`: `scope_not_active`, `scope_unrecorded`). The control plane still answers it as itself (`409` / `404`, naming the status, now with that `reason`). A vertical answers it the way the router answers a hostname with no serving scope, whatever a vertical-supplied mapper decides: `404 not_found`, detail `NO_APPLICATION_DETAIL` ("No application is configured for this hostname."). Before, it was the caller's `400`, or whatever the vertical's own `onError` picked. A request that races a suspension can no longer be told apart from one the router refused. A CP-less vertical's delegated table read answers `404` for an unknown table, where it answered `400`, and the control plane relays that `404`. `vertical-host` drops its `applyProjection refused` pattern, now that the refusal arrives typed. `not_found` may now carry a `reason` extension, as `conflict` and `forbidden` already do.

### Patch Changes

- d5739ca: A copy of a scope (a fork, a snapshot or a preview) never consumes another vertical's events, even when a delivery is addressed to it directly (#2004). `deliverToPeer` into a copy now answers `paused`, with the inert-scope reason: nothing runs, nothing is journaled, and the copy's watermark stays where it was copied. The platform sweep already visited primary scopes only. This applies the same rule at the door. A host with a control-plane directory decides from the directory. A host without one decides from the scope's own copy classification.

  What a copy keeps is unchanged. Its import watermarks and import journal carry over, because they describe the data the copy holds. Staff impersonation sessions were never part of a scope's data, so a copy holds none. A live session opened on the source is refused at every copy and is still honoured at the source after its own backup is restored. The kernel's `scope-copy.ts` now documents both decisions.

- 50ce5e0: Two `runDueJobs` calls on one scope at once no longer run the same job run's handler twice. A drive now claims each due run before its pass. The claim is one conditional write that holds only while the run is still due, and only its winner can go on. It then BEGINS the pass with a second conditional write, which holds while the claim still owns the lease with more than a quarter of it left. The drive invokes the handler if, and only if, that write succeeded. Every lease time is the store's clock as its statement runs, so a clock skew between the coordinator and the store moves no lease. The drive judges its own wait on its own monotonic clock.

  The pass holds a lease, which every step boundary renews. A run whose pass stops reporting is due again when its lease expires, and the next drive takes it over. If that pass had begun, the takeover counts it as a failed attempt, so a pass that keeps dying ends the run `failed` instead of retrying forever. A claim that never began costs nothing. Writes from a pass that lost its lease are refused: its step records, its outcome, and its commit, which no longer drops the new holder's step ledger. A pass that finds its lease gone at a step boundary stops there.

  A claim that does not begin in time starts nothing and costs no attempt. It releases the run after a backoff that doubles per consecutive miss, and the drive reports a warning naming the job, its lease and the delay it saw. After `JOB_ADMISSION_MISS_MAX` (10) misses in a row, the run fails with `JOB_LEASE_TOO_SHORT_NOTE` instead of being claimed forever.

  `registerJob` takes an optional `{ leaseMs }`: how long a pass can go between two steps (default `JOB_LEASE_MS`, fifteen minutes; at least `JOB_LEASE_MIN_MS`, 100 ms). Two stretches are at-least-once by construction: a pass that outlasts its lease between two steps, and a BEGIN whose reply takes longer than a quarter of the lease. Either can let another drive take the run over while the first still runs. Size `leaseMs` to the longest gap between your steps. `JobDriveReport` gains `superseded`, the passes whose outcome was refused because the run was no longer theirs. `JobRun` gains `leaseOwner`, and while a pass holds a run, its `nextAttemptAt` is when the lease expires. `JobDriveReport` gains `warnings`, and `JobRun` gains `admissionMisses`. `_substrat_job_runs` gains three nullable columns, `lease_owner`, `lease_began_at` and `admission_misses`, added on the next wake of an existing scope.

  On Cloudflare, a scope object running this version no longer hands a run to a coordinator from before leases, which would run it without claiming. During a deploy's overlap an old coordinator drives nothing, and the new one drives every run.

- f33b1c3: The peer kill switch (`revokeFromPeer`) is now kept like the schedule kill switch: recorded outside the scope, put back by every carry, held through a point-in-time rewind, and able to switch off a peer whose only authority is tenant-wide.

  **The switch is recorded in the directory.** `revokeFromPeer` and `restoreToPeer` write the directory's record of the peer's position before the scope moves, as `revokeFromSystem` does, in a new `_substrat_peer_switches` table. The record is backfilled once from the admin log, so peers switched off before this release are recorded too. A move that returns nothing to switch takes it back.

  **Every carry puts it back.** `HostAdmin.reassertSystemSwitches` now re-asserts the recorded-off peers after the modules. It is audited as `reassertPeerSwitch`, and each entry in its answer names `vertical` instead of `moduleId`. A hosted provision, reconcile or restore also carries the peers (`switchedOffPeers`, `tenantHeldPeers`), so the deployment switches them back off in the same unit that seats their grants again. A deployment built before this ignores those fields, and the re-assert after the call switches the peers off instead. `HostAdmin.peerSwitchCarry` is the platform's read for this.

  **A rewind holds a switched-off peer.** A point-in-time rewind to before a peer was switched off used to bring the peer's grants back with no switch, so it was admitted again. The rewind now holds the scope's off peers beside its off modules. Every peer entry checks the hold after the scope's own state and is pinned to the scope instance it read: an invoke through `getVerticalScope`, a delivery, `peerCovers`, and a producer's export read for that consumer. While a peer is held, an invoke is refused with `forbidden`, a delivery pauses its edge, and the coverage and export reads answer that the peer holds nothing. The hold ends when the switch moves again on the rewound scope: an operator's ON, or the next reconcile's re-assert. A door now also checks the hold for a subject the scope reports as `ungranted`, because a subject with only tenant-wide authority comes back from a rewind with no row on the scope. The scope refuses a peer call that carries no pin, as it already did for a module call.

  **A peer with only tenant-wide authority can be switched off.** `revokeFromPeer` used to answer `not_found` when the scope held no grant for the peer. Now the switch asks the directory whether the tenant holds a live tenant-wide `vertical:` grant. If it does, OFF writes the scope's switch, and `restoreToPeer` takes it back. For a hosted scope, the platform sends `tenantHeld` with `/internal/peer-switch`, and `peerSwitchLocal` takes it as `opts.tenantHeld`. A deployment built before this ignores the field and answers `not_found`, as before.

  **Two overlapping switch calls end where the newer one put them.** A switch call writes the directory's record, then moves the scope, and the two steps are not one unit. So two calls on the same module or peer could interleave and leave the record saying one position while the scope held the other. A later restore then put the scope back on the record's position, against the operator's newer call. Each call's operation id now fences both steps. The directory refuses a record write from a call older than the one it holds. The scope keeps the newest call it applied per subject, in a new `_substrat_switch_fences` table, and refuses an older move: the answer carries `superseded: true` and nothing is written. The operator's call then fails with `conflict`, and the record and the scope agree on the newer call. Re-asserts and in-unit carries move under the fence of the call the record holds (`switchFences` on the carry routes, `fence` on `/internal/system-switch` and `/internal/peer-switch`), so a scope a newer call has moved stays as that call put it. Before a switch call records or moves anything on a hosted scope, the platform asks the deployment serving it whether it honours the fence (`GET /internal/switch-fence`, behind the platform secret; `VerticalClient.switchFence`; `fenceSupported` on both switch delegations; a host advertises it with `switchFenced`). A deployment built before this answers 404, and the call fails with `precondition_failed` (redeploy the vertical) with nothing recorded and nothing moved. A move must still be answered `fenced: true`, and for a tenant-held module's OFF `deniesTenantGrants`. If one is not (the deployment rolled back between the check and the move), the call fails with `precondition_failed`, and nothing is put back: an unfenced move to undo it could undo a newer call's switch. A re-assert against an older deployment fails, so a reconcile records no receipt for that scope until it is redeployed. An ON now always writes the directory's record, even for a subject that was never switched off, so its fence is never behind the scope's. The record write is also a write-ahead intent: in the same directory transaction, it marks the subject owed a re-assert and clears the scope's reconcile receipt. The mark is cleared only when the scope confirms the move under that call's fence, and the receipt is not written while any mark remains on the scope. So a move that throws (it is retried once), loses its answer, or is followed by a directory failure leaves the mark in place. The sweep then reconciles the scope, and its re-assert sends a fenced move to the record's position for every owed subject, in either direction, even one that already reads that position. Otherwise a record of ON still never turns anything on. Each switched scope costs one extra reconcile on the next sweep.

  **Kernel API.** The record functions take the switch's kind (`'system'` or `'peer'`), and the module-only names are gone: `recordSwitchedOff` and `recordSwitchedOn` (were `recordSystemSwitchedOff` and `recordSystemSwitchedOn`), `restoreSwitchRecord`, `switchRecordsOf`, `switchedOffOf`, `tenantHoldsGrant`, `switchesTableExists`, `dumpCarriesSwitches` and `forgetSwitchesOf`. `moveSwitch` moves either kind, and `switchRecordedOff` takes `verticals` and `tenantHeldVerticals`. `switchedOffInUnit` also accepts a peer's entry. `SWITCH_FENCES_DDL`, `SWITCH_OWED_DDL`, `switchFencesOf`, `switchRecordStatesOf` (each row's position and fence in one read, which every move to the record uses), `recordWriteSuperseded`, `switchSupersededMessage`, `markSwitchOwed`, `switchesOwedOf`, `clearSwitchOwed`, `scopeOwesSwitch` and `reassertOnRow` are new; a switch outcome may carry `superseded` and `fenced`; and `moveSwitch` / `switchSubjectGrants` take a `fence`.

- 2e6133e: A kill switch can be turned off again on a vertical that has not been re-pushed since the switch fence (#2045). Before this change, `revokeFromSystem` and `revokeFromPeer` refused `precondition_failed` on every hosted scope whose deployment predates the fence. Every re-assert of such a scope threw as well, so a reconcile, provision or restore of a scope with a recorded-off module or peer failed instead of switching it back off.

  On a deployment without the fence, only an ON is refused now. The fence exists to stop an older OFF from landing after a newer ON. With every ON refused there, no newer ON exists for an OFF to land after, so an OFF goes through unfenced. Its admin-log row says `unfenced: true`, and its subject stays owed a re-assert. The scope's reconcile receipt stays unwritten, so after the vertical is redeployed, the first re-assert moves the scope again under the record's fence.

  A re-assert on such a deployment applies every recorded OFF. If it owes an ON, it does not send it and refuses at the end, so the sweep records no receipt for that scope. A deployment that attested the fence and then answers a move without it, a rollback mid-call, is still refused as before.

- Updated dependencies [d5739ca]
- Updated dependencies [50ce5e0]
- Updated dependencies [59972cb]
- Updated dependencies [6476e71]
- Updated dependencies [d08b9b1]
- Updated dependencies [f33b1c3]
- Updated dependencies [bc6cc57]
- Updated dependencies [921dfa3]
  - @substrat-run/kernel@0.138.0
  - @substrat-run/contracts@0.138.0

## 0.137.0

### Minor Changes

- 21055d5: A manifest-declared guard that refuses an operation is now recorded, beside refused lifecycle moves (#1745).

  When a guard predicate the kernel runs before an operation throws a `conflict`, both adapters write a row of kind `guard` to the scope's refusal log after the rollback, the way a refused transition is recorded. The row holds the predicate's name, the operation, the problem's `reason`, the record when the predicate named it, the actor and the call. It holds no state, and never the error's message, the operation's input or the guard's config. Any other throw from a predicate, and a guard whose predicate no module contributes, still blocks the operation and records nothing. A guard a vertical composes into its own operation is not recorded.

  A refusal row now keeps only the model's own vocabulary. A transition's from-state is recorded only when the lifecycle declares it, and as `undeclared` otherwise, never as whatever the record's status column held. A reason is recorded only when it is a code, and as `unrecognized` otherwise. A record's type is recorded only when it is spelled as an entity type, and as `undeclared` otherwise; its id is kept.

  - **contracts**: `problemReason`, the snake_case grammar every problem code is written in (at most `PROBLEM_REASON_MAX`, 64), `UNRECOGNIZED_REFUSAL_REASON`, `UNDECLARED_STATE`, and `refusalEntityType` / `UNDECLARED_ENTITY_TYPE` / `REFUSAL_ENTITY_TYPE_MAX`. `assertTransition` carries a declared `from` or `UNDECLARED_STATE`. `refusalRecord.fromState` is now nullable (null on a guard row), and the record gains `guard`. `refusalFilter` takes an optional `kind`. New `nameRefusedRecord(err, { entityType, entityId })` and `refusedRecordOf(err)`, which let a predicate name the record its refusal is about.
  - **kernel**: `markGuardRefusal`, `refusalOf`, the `RefusedGuard` type, and `REFUSALS_REBUILD` / `refusalsAdmitGuards`. `refusalInsert` accepts a guard refusal and now writes the `reason` column for both kinds. `readLifecycleFlow`'s `refused` counts transition rows only.
  - **adapters**: `_substrat_refusals` gains `guard` and `reason`, and `from_state` drops its NOT NULL. A scope that holds the old table rebuilds it on its next wake, in one transaction, keeping every row and the index. `listRefusals` reads both kinds.
  - **engine-protocol**: `requireSigned` and `requireCountersigned` name the record on their `protocol_required` refusal, so a `protocol/all-signed` guard refusal counts against it.

- 7adf5c7: Owner claim links are `become` capabilities (#1686).

  The claim link the dashboard's Owner seat card hands an installer used to be a token whose hash the identity directory kept in a table of its own. It is now a `become` capability in the scope's own Durable Object: it expires after `OWNER_CLAIM_TTL_MS` (15 minutes), works once (`maxUses: 1`), can be revoked, and its use is recorded on the scope's spine as `capability.exercised`. What a claim link does for the installer is unchanged: the 15-minute first-sign-in window, "a new mint retires the old link", and one refusal for every failure.

  - `mintOwnerClaimLink` takes the identity directory and the scope host, the scope's `{ tenantId, scopeId }`, the origin, and optionally the platform actor that asked: `mintOwnerClaimLink({ directory: identityDo(env, ref), host: hostFor(env) }, ref, input.origin, input.actor)`. It mints the capability, records it in the directory as the current link, and revokes the previous one.
  - `mountOwnerClaim` (new subpath `@substrat-run/vertical-auth/owner-claim-routes`) is the redemption, `POST /api/claim-owner`, so a vertical no longer writes its own. It refuses a signed-out caller before reading anything, checks that the secret is the current link before exchanging it (so a stale or unrelated secret is refused without spending its use), exchanges it, and binds the signed-in subject. `noun` and `onClaimed` cover the parts a vertical owns.
  - `IdentityDO` gains `ownerClaimTarget`, `recordOwnerClaim`, `ownerClaimMatches` and `claimOwnerByCapability`, and loses `mintOwnerClaim`. `claimOwner` stays, redeem-only, for links minted before this release: those still work until they expire, at most 15 minutes after the deploy, and a new mint deletes them. It is removed in the next release.
  - `CloudflareScopeHost.mintCapabilityLocal` and `revokeCapabilityLocal` are the platform's `become` mint and revoke for the deployment that serves a scope. They are host methods, not module verbs: module code mints through `ctx.capabilities`, which mints `act` capabilities only.
  - `plausibleCapabilitySecret` (kernel) is the exchange's own first check on a secret, exported for the redemption route.
  - `/internal/owner-claim` accepts an optional `actor`, which the control plane now sends and the `mintOwnerClaim` hook receives as `input.actor`, so the capability records who asked.

  Re-push a vertical to move its claim links onto capabilities. Until then it keeps minting the old way.

- fcb587d: A control-plane-less scope host now checks the (tenant, scope) pair against the scope's own record (#2016). Until now the router's pair was trusted as asserted, and a mismatched pair was refused only because grants are keyed by tenant.

  - Every door into a scope holds the pair to the tenant the scope was provisioned for (its `provisioned_for` receipt, #1738): invoke, attachments, the system, capability, peer and connector doors, jobs, the retry driver and the operator reads. A scope of another tenant is refused with K-3's `not_found` ("unknown scope for tenant"), before any guard, handler or store lookup runs. The check rides the one Durable Object call the CP-less lifecycle gate already made (`ScopeDO.admission`), so a door costs no extra round-trip.
  - The sweeper's schedule and freshness entry points (`runDueSchedules`, `checkFreshness`) hold the pair too, before any grant, cadence row or run is read or written: a roster entry carries a stored tenant, which can be stale.
  - A scope provisioned before the receipt existed is judged by its role rows, as the served-here gate already did. A scope that holds neither (a load from a world that keeps its roles elsewhere, before its repair) has nothing to hold the pair against: it is admitted, and each admission writes a `tenant-unrecorded` warn line (ids only), so a scope that has not converged is visible.
  - The receipt is back-filled only from the platform's word: a provision, a reconcile (every push runs one against the scopes behind it), a restore's repair, or a lifecycle delivery that now names the tenant (`/internal/lifecycle` takes an optional `tenantId`; `VerticalClient.setLifecycle` sends it). A scope's first receipt is written only where its role rows agree: a projection or delivery for a tenant the role rows contradict is refused (409) and pins nothing. A delivery records the tenant of a scope with no role rows only when it holds state (applied migrations, scope tuples, events or schedule state), never in a DO nothing provisioned. A request's tenant is never recorded.
  - The heal converges every served scope, primaries and copies alike: a lifecycle delivery's answer now says whether the scope holds a tenant record (`LifecycleDelivery.tenantRecorded`, absent from an older deployment), the control plane keeps it beside the delivery receipt, and each heal pass asks up to `TENANT_UNRECORDED_PER_PASS` (50) served scopes that have not answered yes, least recently asked first (the ask is noted whatever comes of it, so a deployment that never answers rotates behind the rest), until each does.
  - A load keeps the store's own receipt and never the dump's, so a restore no longer leaves a window with none. `/internal/restore` and `/internal/snapshot` pass the tenant through (`restoreScopeLocal`'s `tenantId`, `snapshotScopeLocal`'s third argument): the copy records it as its own, a store provisioned for another tenant refuses the load, and a snapshot of another tenant's scope is refused before anything is copied. A platform that sends no tenant gets the old behaviour.

### Patch Changes

- b641075: The schedule kill switch now takes back a tenant-wide system grant on the scopes it switches off.

  **A switched-off module has no authority on that scope.** Switching a module off on a scope used to revoke only the module's grants on that scope. A tenant-wide system grant that already existed kept working there: the schedules stopped, but a system-door invoke or a job run acting as the module still passed its permission check. Now the permission evaluator checks the scope's switch before it reads any grant. While the switch is off, it denies the module on that scope whatever the module holds, tenant-wide grants included, on both adapters. Other scopes are not affected. Re-projecting tenant permissions into the scope does not bring the authority back. Restore is still the only lever: once the module is restored, the tenant-wide grant applies there again. The same rule covers a peer vertical switched off with `revokeFromPeer`. `ScopeTupleReader` gains a required `switchedOff(subject)`, which both adapters answer from the scope's own switch.

  **A module held only by a tenant-wide grant can be switched off.** `revokeFromSystem` used to answer `not_found` for a module that had no grant on the scope itself, even when a tenant-wide grant gave it authority there. Now the switch asks the directory: if the tenant holds a live grant for the module, OFF writes the scope's switch (there is nothing on the scope to revoke) and `restoreToSystem` takes it back. A wiped or restored scope gets the switch back for such a module as it does for any other. A module with no authority on the scope at all is still refused as `not_found`. For a hosted scope, the platform sends `tenantHeld` with `/internal/system-switch`, and `systemSwitchLocal` takes it as `opts.tenantHeld`. It also sends the field with a hosted provision, reconcile or restore (`/internal/provision`, `/internal/reconcile`, `/internal/restore`), so the deployment switches such a module back off in the same unit, not only at the platform's re-assert afterwards. `HostAdmin.tenantHeldSystemModules` is the platform's read for this. A deployment built before this ignores the field and answers `not_found` for such a module, as it did before. A deployment built before this would also switch off a module held both on the scope and tenant-wide while its permission check still let the tenant-wide grant through, so every switch answer now carries `deniesTenantGrants: true`, and the platform refuses an OFF of a tenant-held module whose deployment's answer lacks it. `revokeFromSystem` then fails with `precondition_failed` (redeploy the vertical), switches the scope back on and takes the record back, so nothing is switched or recorded. A re-assert against such a deployment fails the same way, so a reconcile records no receipt.

  **No window between the switch and its record.** `revokeFromSystem` now writes the directory's `off` record before it moves the scope, not after. It takes the record back if the move fails or the scope holds nothing to switch off. Before, a tenant-wide grant issued while the scope was moving could get past the refusal added in the previous release. An error during the move does not prove the scope stayed where it was, so the record is taken back only when the scope reads back in the other position, in both directions. A `restoreToSystem` that switched the scope on before it failed keeps its `on` record, so the next re-assert does not switch the module back off. If that read also fails, the scope counts as off: an OFF keeps its record, which the next re-assert completes, and an ON's record goes back to `off`. If the record write itself fails, the call fails with nothing moved. Before, the scope moved and the call reported the record error afterwards. `recordSystemSwitchedOff` returns the prior row. `restoreSystemSwitchRecord` removes a row the failed call created.

- 1c411fc: A point-in-time rewind to before a schedule kill switch was pulled now keeps the module off for its job runs too, not only its schedules.

  The hosted adapter's system door (`getSystemScope`) is where a module's own authority enters a scope: a schedule's fire, a resumable job run's `pass.scope()`, and a module's attachment open all go through it. The door now does the check a schedule pass already did. It reads the module's state from the scope, and for a module that is on, it then reads the rewind hold. A module the hold keeps off is refused with `forbidden`.

  A job pass can run for a long time after it opens the door, so each call through the door is pinned to the scope instance the door checked. A rewind always restarts the scope. A call that lands on a different instance is refused before anything opens, then checked again and retried. If the scope keeps restarting, the call fails closed with `unavailable` after a bounded number of checks. The scope also refuses any call that acts as a module without passing the door. Under a rolling deploy, that can briefly refuse a worker still running the previous version.

  A held module and a scope that keeps restarting both mean "not now": nothing ran. The host's door marks each of these refusals with the job pass whose call produced it, and the job driver defers a pass only on a refusal marked for that same pass. The mark is consumed as it is taken. The driver never defers on an error's shape, since any step or operation can throw the same public reason (`system_door_wait`, the kernel's `SYSTEM_DOOR_WAIT`, which `unavailable` can now carry as well as `forbidden`). A refusal kept by a handler and thrown again on a later pass counts as an ordinary failure. A deferred run keeps its attempts and its last error, and is due again after `JOB_DEFER_MS` (one minute). That wait is not an attempt and has no backoff. `JobDriveReport` gains a `deferred` count.

  The job driver now takes due runs in the order they became due (`JOB_RUN_DUE_AT`, which is `next_attempt_at`, or the start time when there is none, then id), on both adapters, backed by a new `_substrat_job_runs_due_at` index. Before, it took them by age, so an older run that kept waiting (a deferral or a retry backoff) headed every drive and could take the turn of a run that had been due longer. Each drive now picks its runs from one snapshot: the keys of the due runs, read in a single query (the store port's `due` becomes `dueKeys`). It then reads each run again just before running it, and skips one that is no longer running or no longer due. Within one drive a run is never taken twice and never skipped by paging. A run that moves, or becomes due, after the snapshot is left for the next drive. The re-read reserves nothing, so two drives overlapping on one scope can still run the same run; one driver per scope at a time remains the stated bound.

  The scope answers a call pinned to the wrong instance with a dedicated `systemDoorMoved` field, never with an error, so an operation's own error is never mistaken for one, whatever its text.

- Updated dependencies [7559e1a]
- Updated dependencies [21055d5]
- Updated dependencies [b641075]
- Updated dependencies [7adf5c7]
- Updated dependencies [1c411fc]
- Updated dependencies [fcb587d]
  - @substrat-run/contracts@0.137.0
  - @substrat-run/kernel@0.137.0

## 0.136.0

### Minor Changes

- 1af2d47: Async work writes an invocation line (#1901). A consumer delivery, each retry, a dead-letter and a schedule run used to write nothing, so a consumer that failed every attempt showed only as a dead-letter count.

  - The scope host writes one line per unit of work, in the request line's shape plus `kind: 'consumer' | 'schedule'`. A request's line still has no `kind`; read a missing one as `request`. Both lines are built by the new `invocationLine`, so they share one grammar.
  - A consumer's line (a module consumer, an executor, or an imported event's handler) names the consumer as `operation` and carries `eventType`, `eventId`, `attempt` and `outcome`: `delivered`, `retrying`, `dead-lettered`, `inert` (a copy's held delivery, at `warn`) or `routed`. A schedule's line carries `dueAt` and `latenessMs`, with `outcome` `ok` or `failed`.
  - Ids, names and the thrown error's `errorCode` only. No payload, and no error text.
  - A unit in a call's tail logs under the call's id. A unit outside any call logs under an id minted for it, and its `ctx.log` lines carry the same id.
  - A pass writes at most `ASYNC_LINES_PER_PASS` (100) lines, then one `suppressed` line that counts the rest per `<kind>:<outcome>`.
  - `SqliteScopeHostOptions.invocationLineSink` redirects the lines; the default, and the Durable Object host, write them to the console. Both adapters pass the new `asyncLogContractSuite`.
  - `InvocationLogLine.method` and `.path` are now `string | null`; they are `null` on an async line.
  - The control plane's request reads gain a `kind` facet (`REQUEST_FACET_KEYS`), and each `RequestRecord` carries `kind`, `outcome`, `eventType`, `eventId`, `attempt` and `latenessMs`. The telemetry cube groups by `kind`. Past the router cut-over, the request cube adds the async lines the router never meters (`AggregateSource.asyncRequests`).

  These lines ship inside the vertical's adapter, so a vertical writes them after it upgrades and pushes again, not on a platform deploy.

- fb1f624: Attachments work on a hosted vertical with nothing to wire. When any module declares `attachmentTargets`, `substrat push` now declares the attachment blob store itself (`ATTACHMENT_BLOB_BINDING`, `ATTACHMENTS`), so the platform mints and binds a bucket for every installed tenant; and `CloudflareScopeHost` resolves the bucket for the tenant it is serving on its own, with `attachmentBuckets` left only as an override. Before this, no deployed vertical could upload an attachment. Re-push a vertical that declares attachment targets to get its buckets.

  The push refuses `ATTACHMENTS` declared as a per-tenant relational store, or taken by one of the vertical's own bindings. `blobStoreBindingName` and `tenantStoreBindingName` now refuse a tenant id that is not a ULID, so no id can spell another tenant's binding.

- 30c2cda: A scope's copy-origin record now holds two separate facts. One is the copied-events mark: the newest event a load brought in from another scope, which that scope's queued work is held behind. The other is whether the scope is a copy, which a host with no control-plane directory reads to hold a copy's effects inert. A load into another scope id sets only the mark. The scope is classified a copy only when the platform's directory says it is not primary. That covers a preview, a fork and a snapshot, so one install's backup restored onto another install now runs its own effects, and the work it copied still never runs there. The new `_substrat_copy_origin.is_copy` column is added in place. A row written before it reads as a copy, as it always did. `clearCopyMarker` now clears the classification of any such row and keeps its events mark, so it no longer answers `carries-events`. Previews and snapshots are created with the directory's classification attached.

  Release order: deploy the control plane first, so every preview and snapshot it creates carries the classification. Then re-push the hosted verticals. Then run `pnpm scopes:mark-copies --dry-run` followed by the real pass, which classifies any copy a vertical on the new runtime loaded while the control plane was still behind. A preview's outbound requests stay refused throughout, because the egress gate reads the directory, not the scope's store.

- 3ed9e9d: Host-side exports start moving out of the kernel (part of #1978). Every existing import keeps working: the kernel still exports each one for this release, as the same binding, and marks it `@deprecated` with its new home.

  - **Header names** move to `@substrat-run/contracts`: `PLATFORM_SECRET_HEADER`, `PLATFORM_REQUEST_HEADER`, `EXPORTED_EVENTS_HEADER`, `CONNECTOR_ATTACHMENT_RECORD_HEADER`, `LIVE_MODE_HEADER` and the `LiveRefusal` type. They are importable from the package root and from a new `@substrat-run/contracts/wire-headers` subpath, which imports nothing.
  - **`@substrat-run/vertical-host`** now exports `invocationLog`, `withInvocationLog`, `invocationStampOf`, `INVOCATION_RECORD_KEY`, `readRoutedNode`, `RouterAssertionError`, `assertPlatformCall`, `PlatformCallError`, `kickFlags`, `isUpgradeRequest` and their types. Import them from there.
  - **`@substrat-run/adapter-cloudflare`** now exports the Analytics Engine connector-call recorder: `analyticsEngineConnectorCallRecorder`, `CONNECTOR_CALL_DATA_POINT_LAYOUT`, `connectorCallDataPoint` and `AnalyticsEngineDatasetLike`. The neutral recorder interface stays in the kernel.
  - **`@substrat-run/control-plane-api`** now exports `isTerminalDispatchFailure`, `isTerminalProviderError`, `providerErrorStatus` and `RETRYABLE_CLIENT_STATUSES`.
  - `invocationLevelOf` and `InvocationLevel` were already defined in `@substrat-run/contracts`. The kernel's copies of those exports are deprecated in favour of contracts.

  The scaffold template and the demos now import from the new homes. Nothing a deployed vertical sends, reads or logs changes.

- 7a28aea: The platform supplies the scope sweeper that runs a vertical's declared schedules (#1902).

  A vertical that declares `schedules` no longer has to export `defineScopeSweeperDO`, bind a `SWEEPER` store, or call `noteScope`/`forgetScope` from its platform hooks. When a version declares schedules and its worker entry exports no sweeper, the uploader adds one: the class `SweeperDO`, bound as `SWEEPER`, its migration, and the platform entry's re-export of it. The class is generated from `defineScopeSweeperDO` into `platform-entry.generated.ts` (`pnpm lint:platform-entry --check`).

  - `mountPlatformSurface` registers the `hostFor` it is given, which is the host the supplied sweeper runs. It adds a scope to the supplied sweeper's roster after provision and reconcile, and removes it after delete-scope, when the upload sets `SUBSTRAT_SCOPE_SWEEPER`. New exports: `registerScopeSweepHost`, `registeredScopeSweepHost`, `platformSweeperOf`, `PLATFORM_SWEEPER_VAR`.
  - `substrat push` reads the entry's own sweeper classes from source and sends them as the manifest's new `sweeperClasses` (`[]` for none). The push route decides from that declaration, never from the bundle's bytes, and decides once: the answer is recorded with the version (the stored manifest's `platformSweeper`), and promote, re-serve and backout reuse it without re-deciding, so they can never refuse over it. A version pushed before this keeps exactly what it had. An own sweeper is kept, and the push is refused (422) if no binding names it. The platform's names, bound to something else, are refused rather than overwritten. A push from an older CLI falls back to the conventional names (`SWEEPER` bound to `SweeperDO` is the vertical's own, neither means none), and refuses a half-match.
  - Every control-plane response carries `x-substrat-platform-features: scope-sweeper` (`PLATFORM_FEATURES_HEADER`, `PLATFORM_FEATURE_SCOPE_SWEEPER` in contracts). Before uploading a version that leaves the sweeper to the platform, `substrat push` checks for it, and refuses when the control plane does not list it, since an older control plane would accept the version and never run its schedules.
  - A vertical that drops its own `SweeperDO` keeps the same Durable Object namespace on its serving script, so its roster and its armed alarm carry over and the in-place migration is empty.
  - The push gate (and `lint:schedule-sweeper`) no longer refuses "no sweeper". It refuses an own sweeper nothing binds, the platform's names taken, or an installed `@substrat-run/vertical-host` too old to register the host.
  - `defineScopeSweeperDO` checks ids with a pattern instead of the contracts schemas, so the supplied module carries no zod.
  - The `npm create substrat` template still wires its own sweeper, which keeps working unchanged. It drops it once a control plane carrying this is live, since `substrat push` refuses to leave the sweeper to a control plane that does not supply one.

- 7418e7e: Previews and forks are inert: a scope that is not primary causes no outbound effects (#2005).

  A fork, a snapshot and a preview of either kind still run their code and commit their writes, but nothing they ask for leaves them. One predicate decides it, `isPrimaryScope`, and every outbound door applies it:

  - The platform-intent drain settles a non-primary scope's own intents `failed`, attributed to the platform, with the new `INERT_SCOPE_REASON`, and runs no handler. The settle lands no ops-failure row. `model-usage` and `sweep-runs` still land, because they record something that already happened. `drainScopePlatformRequests` now takes a `PlatformDrainContext`, which requires the scope's `kind` and `forkedFrom`, and decides from them.
  - Executor and connector dispatch, on both adapters (the emitting call's tail and `drainDue`), journals a non-primary scope's deliveries terminal with the same reason and never runs the handler. `ExecutorDrainReport` gains an optional `inert` count. A CP-less hosted vertical, which has no directory, reads the scope's own copy-origin row instead. Every copy now holds that row, an empty copy included. Every carry onto a non-primary scope marks it (`restoreScope`'s `markCopy`). The new staff route `POST /scopes/mark-copies` (`pnpm scopes:mark-copies`; paged, resumable, dry run, admin-logged as `markScopeCopy`) marks copies made before the row existed, suspended and archived ones included, through the vertical's new `/internal/mark-copy`. Reactivating a copy marks it first. Each marker request carries the directory's classification (`scopeLineage`), and the vertical refuses to mark a primary. `POST /tenants/:t/scopes/:s/clear-copy-mark` (staff, logged as `clearScopeCopyMark`) clears a mistaken mark on an install, through `/internal/clear-copy-mark`.
  - `RouteTarget` gains `primary` (defaulted to `true` for a resolver that predates it). `RouteTarget` also gains `hostnames`, the scope's active hostnames, defaulted to `[]`. The router hands all of it, with the hostname the dispatch serves, to the egress worker. The worker refuses every third-party subrequest from a non-primary scope, and every write to another platform app, metering both as `inert`. Reads of other apps, any request to a hostname of the copy's own scope, and the relay still pass, and each of them leaves with `redirect: 'manual'`, so a redirect cannot carry a copy past the rule.
  - The sweep's schedule and freshness phases filter on `isPrimaryScope`, so a clean-room preview no longer fires its schedules.
  - Previews and forks cannot send email or change a tenant's connections: the email relay, the connection relay (including the route a consent round's callback stores through) and connect-url refuse a non-primary scope with a 403.
  - `isPrimaryScopeRow` answers the same predicate over a raw directory row.

### Patch Changes

- 4fdad69: A copy of a scope keeps the source's history and none of its power. A fork, a snapshot or a preview, or a backup of one scope restored onto a different scope, now starts with no link shares, so a live link no longer also opens the copy. Nothing the source had queued runs from the copy either: platform requests and job runs that were still in flight arrive settled as failed with a "not carried" reason, executor retries arrive finished, and events the source emitted are never delivered to the copy's consumers or executors, nor shipped to the event lake a second time. Events the copy emits itself flow as before. A backup restored into the scope it came from, or a scope moved onto a new version, keeps everything. A restore that does not say which scope its backup came from is treated as a copy, and one presented as the target's own backup is treated as a return. The kernel records a copy's origin in a new spine table, `_substrat_copy_origin`; `capabilitiesForLoad`, `settleCopiedWork` and `emittedHere` are the rules both adapters apply.
- 4964eb8: A preview push or `scope bind` that moves a scope's data into another version's deployment now wipes the copy it leaves behind (#1722). Once the bind lands, the old copy is emptied to a `carried_away` marker rather than reaped, so a later bind back to that version can carry the data in again. The three bind tails (preview push, `scope bind`, serving-pin repair) are now one.

  **Only one of two racing carries binds.** The bind expects the version the data was copied from, so of two pushes that read the same binding only one lands. The other is refused with a 412, and its copy is discarded, unless the preview is now served from that same deployment (a CI retry of the same version). A carry also refuses, before restoring anything, an export from a scope that was re-pointed meanwhile, or from a store that was already wiped. Right before it binds, a carry reads its source again. If anything changed there since the export (a write, a load, or a clear of its copy marker), it carries again from a fresh export. After three tries it is refused with a typed 409 (`carrySourceChanged`), with nothing bound.

  **Every act on a store is fenced on that store.** A scope DO keeps a load stamp and a write revision in `_substrat_meta`, and neither ever leaves in a dump. Every load replaces the stamp. Every write advances the revision inside the transaction that commits it, an in-place update such as a drain receipt included.

  - A carry's export (`/internal/export?stamp=1`) hands both over, in the `x-substrat-load-stamp` and `x-substrat-write-revision` headers, read in the same call as the dump.
  - A carry reads the destination's marker (`/internal/load-marker`) and sends it back as `expect` on `/internal/restore`, so a retried push never overwrites a store another run bound and wrote to.
  - The source wipe (`/internal/wipe-carried`) runs only if the source still holds what the carry exported, so a rollback that restored there meanwhile keeps its data.
  - Every comparison happens inside the act's own transaction, and a refusal answers 412.

  **A copy that took a write the carry did not copy is kept, not wiped.** It is recorded as `source-copy-kept` and protected in its own store: every load into it, a bind back included, is refused (409) until staff resolve it through the staff-only `GET /tenants/:t/scopes/:s/kept-copy` and `POST …/kept-copy/resolve`. The resolutions are:

  - `discard`;
  - `restore-forward` over the live store, acknowledging the live writes it replaces. It is fenced on the binding throughout, and discards the kept copy only once its data is where the scope still routes;
  - `release`, for a kept copy that turned out to be the live store.

  `GET …/kept-copy/export` pulls the kept copy under the governed export's rules (residency, masking unless `full=true`, access-logged) for reconciling by hand. Each resolution is fenced on the kept copy's load stamp and revision, and logged through the new `HostAdmin.recordKeptCopyResolution` (admin action `resolveKeptCopy`). A copy the carry wiped refuses writes, so a stale request still routed to it lands nothing.

  **Copy marking (#2005).** A copy the carry wipes or keeps stays marked a copy whenever the directory says the scope is not primary, including a copy made before the marker existed. Marking a store a copy never counts as a write the carry missed. Clearing a mistaken marker does count. If a staff clear lands after the carry's last check of its source, the source records it, and the platform brings the clear to the store the scope now runs on: it clears that store's marker, fenced on this carry's own load of it and its revision (`/internal/clear-copy-mark` takes `expect`), and only then discards the source. A store another load has replaced meanwhile keeps its marker.

  **Older deployments.** A deployment built before this release answers 404 on the new routes. Only a 404, a 501, or an HTML shell served as `text/html` reads as an older deployment. A lost, truncated or malformed answer is a failure, never a fallback. There, the wipe falls back to an unconditional load of the tombstone through `/internal/restore`, guarded by a route re-read and by the rollback checking its own store. The restore is guarded only by the binding read right before it. **Re-push every vertical after this release** so its scripts carry the fenced paths. The two remaining old-script windows close as each vertical is re-pushed.

  The cleanup is best effort: a carry that fails between its restore and its wipe can still leave a copy, and reconciling those is not done yet.

- b9b3b82: The rest of #1713: the platform's drain waits on a held scope, lifecycle deliveries carry the directory's revisions, and the connector doors hold too.

  **The drain waits.** A hosted scope that is suspended or archived, or whose tenant is suspended or deleting, keeps its platform intents (a connector delivery the control plane runs, a sibling to provision) pending. The drain still lists them, so the backlog counts them, but runs none and settles none, so no attempt counts toward the give-up ceiling. The first drain after the scope is live again runs each one once. A held drain reports `held: true` with everything in `pending`. `PlatformDrainContext` gains a required `lifecycle: { scope, tenant }` from the directory; a scope whose tenant has no record is treated as held. `lifecycleRefusal` takes just the two statuses, so the drain and the deployment judge by one predicate.

  **Revisioned deliveries.** Every lifecycle delivery carries the directory's `revision: { epoch, scope, tenant }`, and `/internal/lifecycle` refuses one without it (400). Every directory restore mints a newer `epoch` (kept out of directory dumps), so after a restore the heal pass brings each hosted scope onto what the restored directory says, in either direction: a scope its deployment ran live is held if the directory says suspended, and one it held runs again if the directory says active. A receipt now records the full revision acknowledged, not only the statuses, so a restore that left a scope's statuses unchanged still re-converges. A restore onto a fresh directory, whose clock may be behind an epoch a scope already holds, converges too: the scope refuses and answers its revision, and the directory raises its epoch past it and delivers again. That raise happens only on a directory that has been restored, and never past an epoch more than a day ahead of the clock; anything else is an ops failure (`scope.lifecycle` / `foreign-epoch`) and no raise, so a deployment answering with a forged epoch cannot move the platform's. A lifecycle a scope stored before revisions existed still holds the scope by its statuses, and any revisioned delivery replaces it.

  **The connector doors hold.** On a CP-less host, `connectorInvokeLocal`, `connectorAttachmentUploadLocal` and `connectorAttachmentOpenLocal` (the far end of the platform's connector pass and dispatch) refuse a held scope in the directory's words, as every other door does.

- cdf32ab: A paged read is now served in the order it declares. An operation declaring `paged: { …, order: 'desc' }` used to be served oldest-first whenever the caller named no order, while its OpenAPI document said newest-first. The declared order is now the default over HTTP, over MCP and in process alike, on both adapters, and an explicit `order` still wins. `operationInputsOf` applies it, so a module wired with `operationInputs` needs no change. The MCP tool schema now states a declared order as its default.

  A kernel-composed page's `nextCursor` is now an opaque, versioned token that names the walk that minted it. Hand it back, or follow the `Link` header; never build or parse one. A cursor replayed under a different sort or order is refused with `validation_failed` and `reason: 'cursor_restart'` (`PAGE_CURSOR_RESTART`, exported from `@substrat-run/contracts`), which means read the first page again, rather than answered with rows the caller has already read. A cursor minted before this release continues in the ascending default walk it came from and is refused anywhere else, so a descending walk in flight across the upgrade restarts once. An old cursor whose id is not a ULID is also refused, and that walk restarts once too. `CursorMismatch` is exported from `@substrat-run/kernel`, and `validation_failed` problems may now carry a `reason`.

- 18069f9: Suspending a scope or a tenant now stops a hosted vertical's own work on it, not only its requests (#1713). Until now the router refused a suspended scope's requests, but the vertical's sweeper, retries and job runner never pass the router, so a suspended scope kept firing its schedules and running its deliveries.

  **The platform delivers the lifecycle.** After a scope transition (suspend, unsuspend, archive, unarchive) or a tenant status change, the control plane posts the scope's state to the deployment that serves it, at the new `/internal/lifecycle` route: `{ scopeId, lifecycle: { scope, tenant, at, revision: { epoch, scope, tenant } } }` (the new `scopeLifecycle` contract), answered with a `lifecycleDelivery`. A tenant change goes to every hosted scope under the tenant. A live scope whose deployment already runs it live is not posted to, so an activation changes nothing on the wire. Deliveries are ordered by revisions the directory keeps, `{ scope, tenant }`, each bumped in the same transaction as the status change it counts (a new `lifecycle_revisions` directory table). The scope keeps a delivery only when it is strictly newer on one revision and older on neither, so a late delivery cannot undo a later one, and a repeat of the same state is refused. A directory restore mints a newer epoch, compared before the counters, so a restored directory's deliveries win over everything the history it replaced delivered.

  **One gate, deferred rather than dropped.** A CP-less `CloudflareScopeHost` checks the stored state at every door that runs a scope's work: `getScope`, attachments, capability, impersonation and peer doors, subscriptions, `getSystemScope`, `drainDue`, `startJobRun`, `runDueJobs`, `dispatchConnector`. A held scope is refused in the same words the directory uses (`scope not active (status: suspended)`, `tenant not active (status: …)`). The deferring entry points leave everything due:

  - The sweeper skips a held scope whole and counts it in `ScopeSweepReport.held`.
  - `runDueSchedules` reports `lifecycleHeld` with every schedule `skipped` and moves no cadence row.
  - `checkFreshness` judges nothing.
  - The executor drain attempts nothing (`ExecutorDrainReport.lifecycleHeld`).

  Unsuspending resumes all of it on the next pass, once. An operator's reads (dead letters, job runs, platform requests, delivered grants) still work on a held scope.

  **A missed delivery heals.** A delivery that fails never blocks the transition. It lands as an ops-failure row (`scope.lifecycle` / `deliver`). The directory records what each deployment acknowledged in a new `scope_lifecycle_receipts` table. On every cron pass, `CloudflareScopeHost.healLifecycles` re-delivers to every hosted scope whose receipt differs from the directory, and again to every scope held now. A restore of a backup taken before a suspension does not lift it, and a copy never inherits its source's state. A scope that has never received a lifecycle runs as before.

  Re-push every vertical after this release so its deployment carries `/internal/lifecycle`. Until then, a delivery to it fails and is retried by the heal pass. The platform intents of a suspended hosted scope (connector deliveries the control plane drains) are not yet deferred; that is a separate change.

- Updated dependencies [1af2d47]
- Updated dependencies [fb1f624]
- Updated dependencies [4fdad69]
- Updated dependencies [4964eb8]
- Updated dependencies [30c2cda]
- Updated dependencies [b9b3b82]
- Updated dependencies [3ed9e9d]
- Updated dependencies [cdf32ab]
- Updated dependencies [7a28aea]
- Updated dependencies [7418e7e]
- Updated dependencies [18069f9]
  - @substrat-run/kernel@0.136.0
  - @substrat-run/contracts@0.136.0

## 0.135.0

### Minor Changes

- 1dca2da: An operator can now read the capabilities a scope has minted. `HostAdmin.listCapabilities` returns the directory `ctx.capabilities.list` reads from inside a module, newest first: for each link share or claim link, what it may do (its entity, keys and operation allowlist, or the principal a claim link yields), who minted and revoked it, when it expires and how often it has been used. Live capabilities are listed unless you ask for `includeRevoked`, and you can narrow to one entity. The read is paged: pass the previous page's `nextCursor` as `cursor`, and `nextCursor` is set only when more records follow, so a scope with hundreds of links can be read to the end. A record never carries a secret or a hash. The control plane serves it at `GET /tenants/:t/scopes/:s/capabilities`, to staff only, and reads a hosted scope's directory through the vertical's own `/internal/capabilities`. `ControlPlaneStaffClient.listCapabilities` calls it, and the console's scope page has a Capabilities card. `capabilityStatus` in contracts names a record's standing (live, used up, expired, revoked).
- 8c64633: Refused lifecycle moves can now be read back row by row. `HostAdmin.listRefusals` returns a scope's recorded refusals newest first: the record, the state it was in, the operation, where that operation leads when it is legal, who tried and what kind of actor they are, the problem code (`invalid_transition`), and the call it happened in. You can narrow it by record, actor, operation, call or time window, the same way you narrow the denial log, and each read leaves an access-log entry.

### Patch Changes

- 3328549: A composed engine's own declared schedule now runs on an install that holds the vertical's entitlements and not the engine's. Before, the §4.3 gate asked a schedule for the SKU of the module that owns the operation, so `engine-absence`'s `absence/expire-stale` failed on every standard meridian install. Now an invoke through the system door (`getSystemScope`) of an operation that the same module binds and declares in its `schedules` needs no SKU. Its `system:<moduleId>` grant is the switch, as it already was for permissions. Every request-reachable door still needs the operation's own key, and so does a system-door invoke of any other operation. The kernel exports the rule as `requiredEntitlementFor`, with the `OperationEntitlement` type, and both adapters run it. The contract kit adds `scheduleEntitlementContractSuite` and its `composedEngineMod` / `composerMod` fixtures.
- Updated dependencies [8267b83]
- Updated dependencies [1dca2da]
- Updated dependencies [3328549]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/kernel@0.135.0
  - @substrat-run/contracts@0.135.0

## 0.134.0

### Minor Changes

- 176fe60: Attachments are now searchable by their content. Each upload queues a text extraction job in the same transaction as the upload, so an extraction failure can never fail the upload. The kernel parses no file format itself (K-43). The new `@substrat-run/attachment-extractors` package holds the parsers, and a host is constructed with them (`attachmentExtractors: defaultAttachmentExtractors()`). They read plain text, Markdown, CSV and other `text/*` files, HTML, DOCX, XLSX and PPTX, with no dependency: the zip reader uses the web-standard `DecompressionStream`. PDF is not extracted yet, and nothing is OCR'd. A host given no extractor for a type records it as unsupported. Whatever an extractor returns, the kernel holds it to the output cap, a time budget and a valid shape. Every attachment records its extraction state (`pending`, `indexed`, `empty`, `unsupported` or `failed`, with the reason), which module code reads with `readAttachmentText(ctx, attachmentId)`.

  `ScopeAttachments.search(term, { limit })` returns matching attachments newest first. It decides which owners the caller may read before it looks at the term, using the check `open` makes (the target's `readPermission` on the owning entity), and matches only among them. An attachment the caller cannot open neither appears nor takes a slot. Search returns no count, score or snippet. A caller without scope-level read on a type has that type's owners checked one by one, up to 2,000. Past that, the search is refused with `forbidden` and the reason `attachment_search_too_many_owners`, whatever the term.

  `registerJob` now refuses a job under the kernel's own module id: the kernel runs that job itself.

  Extracted text is capped at 512 KiB per attachment, and the bundled zip reader inflates at most 16 MiB per file. Removing an attachment removes its text. Scope dumps carry no extracted text: a restore or fork re-queues extraction for the attachments it brings back. The scope sweeper's `runJobs` option drives the extraction job, and no deployment has to register it.

### Patch Changes

- 6f7c650: Three of the registry's refusals are thrown as `substratError('conflict', …)` rather than a bare `Error` (#113 phase 5): `registerVertical` refusing a slug under a different owner (`vertical … is owned by …`), `setVerticalListed` refusing a prod version only the auto-admission note vouches for (`… is auto-admitted (private self-serve) …`), and `bindScopeVersion` / `promoteVersion` refusing a version that is not admitted (`… not admitted — it cannot be bound to a scope` / `… promoted`). The sentences are byte-identical; each refusal now carries its own code, so a transport renders the 409 from the declaration instead of a caller recognising the message. All four sites are thrown on the COORDINATOR, in Worker code, never inside a Durable Object, which is what makes this possible today. No interface, migration or permission change.
- 1addd27: `readScopeTable` refuses a page bound SQLite would misread: a limit that is not a positive integer, and an offset that is not a non-negative integer, including `NaN` and non-finite values, are refused as `validation_failed` instead of reaching `LIMIT` / `OFFSET`. A large valid limit is still clamped to the page maximum. The kernel exports `assertRowOffset` beside `assertRowLimit`.
- 560eec4: Subject erasure now reaches the spine's free-text columns. A recorded idempotent response that names the subject becomes a redaction tombstone, and a retry under its key is refused rather than replayed or re-run. Ops-failure messages, issue exemplars and sweep records are rewritten to a redaction note when they quote an intent the erasure redacted or name the subject's id. Another tenant's rows are never touched. Issues now record whose failure their exemplar came from (`_substrat_issues.last_owner_kind` and `last_tenant_id`, additive directory columns, backfilled where the retained failure rows prove a single origin). A tenant's exemplar is rewritten only for that tenant, the platform's own on a direct match, and one of unknown origin is left alone. A queued `sweep-runs` intent gets the same note in the entry error that named the subject. Erasing through a coordinator now refuses a scope still running an older ScopeDO that cannot do this, before the subject key is destroyed. The scheduled platform pass now also prunes ops failures, issues and sweep runs past their retention (`HostAdmin.pruneTelemetry`), oldest first and a bounded batch per table per pass, so those bounds hold on a directory that records nothing new and a large backlog drains over passes.
- Updated dependencies [176fe60]
- Updated dependencies [4347933]
- Updated dependencies [4347933]
- Updated dependencies [1addd27]
- Updated dependencies [560eec4]
  - @substrat-run/kernel@0.134.0
  - @substrat-run/contracts@0.134.0

## 0.133.0

### Patch Changes

- 8a32578: Allow resumable job runs to declare a data subject so erasure also redacts external results and error text without a classified event envelope. Refuse coalescing runs with different subjects; preserve legacy runs with an unknown subject through an additive schema upgrade.
- c74c091: Add an optional expectedVersionId to scope version binding. Both adapters atomically refuse stale binding updates, including an expected unbound scope, so concurrent data moves can guard their final pointer change.
- a128e65: Allow CP-less hosts to declare their service principal IDs for reconciliation, so service roles cannot prevent the owner-of-record from being restored when every human holder is locked out. Ticket0 supplies its durable service-account record; service authority and deliberate human handovers are preserved.
- Updated dependencies [8a32578]
- Updated dependencies [c74c091]
- Updated dependencies [a08c42e]
- Updated dependencies [a128e65]
  - @substrat-run/kernel@0.133.0
  - @substrat-run/contracts@0.133.0

## 0.132.1

### Patch Changes

- a2f02b1: Record each newly applied scope migration's duration and number of SQLite data rows changed. Both adapters preserve null metrics for migrations that ran before recording began, and the control plane carries the new values to the dashboard's schema history.
- Updated dependencies [a2f02b1]
  - @substrat-run/kernel@0.132.1
  - @substrat-run/contracts@0.132.1

## 0.132.0

### Patch Changes

- @substrat-run/contracts@0.132.0
- @substrat-run/kernel@0.132.0

## 0.131.0

### Minor Changes

- 012b2c8: The admin log now records who a service acted for, and the dashboard's tenant credential reaches only the routes the dashboard uses.

  - An admin-log entry carries `onBehalfOf`: the principal and tenant of the person the actor acted for, plus the impersonation stamp when a staff member was acting as them. `actor` is unchanged and still names the credential that executed. A row written with nobody behind it has `onBehalfOf: null`, which is also how every earlier row reads.
  - `ScopeHost.attributed(onBehalfOf)` returns a view of the host whose admin rows carry that person. This covers the `admin` surface and host-level writes such as `provisionScope`. Each view is independent, so concurrent requests never see each other's person. Both adapters implement it, and the contract suite holds them to it.
  - A tenant token can name the person it was minted for. `POST /tenant-tokens` accepts an optional `principal` and `impersonation`, and the control plane writes every admin row for that token through an attributed view. The person is attribution, not authority: what the token may reach is decided by its tenant alone.
  - The tenant credential's allowlist names each route under `/tenants/<own>/…` instead of one catch-all per method. It no longer reaches the tenant's own status, entitlement revocation, redrain, adopt-serving, unsuspend or unarchive.
  - A tenant credential may grant its own tenant only an entitlement that a vertical it can see declares, or that vertical's bare slug. It cannot set plan fields.
  - `rebind-vertical` answers 404 when a confined caller names a target vertical it cannot read.

- 56091f8: The member invite routes now apply the role-assignment bound (#1931). An admin can create an invite only at a role whose permissions they already hold at the scope, and revoke one only on the same terms, judged by the role the stored invite confers. A refusal is a 403 naming the missing permissions, and nothing is granted, recorded or removed. The admin gate still runs first, before the body is read, so a caller it refuses gets the same answer as before whatever they sent.

  This needs three changes from a vertical that mounts `mountInviteRoutes`. Its `requireAdmin` returns the `{ principal }` it admitted. It passes `canAssign` for revoke and `assignScopeRoleBounded` for create, both wired to the host with the request's tenant and scope. A mount missing either dep, or with a gate that names no caller, refuses both routes instead of running them unbounded.

  The host read, `host.canAssign(tenantId, scopeId, principal, roleKey)`, gives the answer `ctx.canAssign` gives that principal inside an operation, from the same projected role and the same comparison, so an entity-narrowed grant does not satisfy it. The new `host.assignScopeRoleBounded(tenantId, scopeId, caller, assignee, roleKey)` checks that bound and writes the scope grant in one serialized scope task. A refusal returns the missing permissions and writes no role tuple. Both adapters implement these methods, and the permission contract suite checks their answers and grant effects. The identity directory gains `getInvite`, which reads one open invite by its principal.

  An invite whose role the tenant no longer defines can still be revoked. That role confers nothing, and the route lets through exactly the host's "no such role" refusal for that role; any other error still refuses. The kernel exports that refusal as `unknownRoleError` / `isUnknownRoleError`. On a host without a control plane, `host.canAssign` checks the scope was provisioned for the tenant it is asked under, and refuses as an unknown scope otherwise.

  `ScopeHost.canAssign` and `ScopeHost.assignScopeRoleBounded` are new required members of the `ScopeHost` interface, so a host implemented outside these two adapters must add them.

- e5c21fc: Background jobs can now open attachment bytes through a read-only system surface. The host validates the registered module and scope; each open checks the attachment target's read permission against the module's system grant before returning bytes. The Cloudflare and SQLite adapters implement the same `ScopeHost.getSystemAttachments` contract.

  The scope sweeper can drive due resumable jobs when `runJobs` is enabled. A deployment can provide `startJobs` and `jobStartIntervalMs` to start or coalesce recurring runs per scope at a paced interval. The callback runs before the job driver, and its last successful start time is kept in the sweeper's durable storage.

### Patch Changes

- Updated dependencies [012b2c8]
- Updated dependencies [56091f8]
- Updated dependencies [e5c21fc]
  - @substrat-run/contracts@0.131.0
  - @substrat-run/kernel@0.131.0

## 0.130.1

### Patch Changes

- @substrat-run/contracts@0.130.1
- @substrat-run/kernel@0.130.1

## 0.130.0

### Minor Changes

- 65a0690: A directory restore now builds every directory table from the running code's own schema, and takes only the rows from the dump (#1912). Since #1898 that held for the `_substrat_*` tables; the platform's registries (`tenants`, `scopes`, `hostnames`, `verticals`, `vertical_versions`, `vertical_version_migrations`, `vertical_channels`, `vertical_channel_history`, `orgs`, `tenant_stores`, `blob_stores`) still took the dump's own `CREATE TABLE`. So a dump declaring `verticals.tenant_provisioner … DEFAULT 1` gave every vertical registered after the restore the tenant-provisioner capability without a staff grant, since registration does not name that column (the same for `email_sender` and `installs_blocked`), and a `COLLATE NOCASE` on `tenants.slug` or `hostnames.hostname` changed how those lookups match.

  The rules are the spine's: a column the dump lacks takes the running code's default, so a dump taken before a directory migration still restores; a column this code does not know is kept as a plain untyped column, lowercased, with its values; a column named for SQLite's rowid is refused. A table the directory does not build is now refused, spine or not, naming every such table: an extra table would keep the dump's own DDL, and one declaring `REFERENCES tenants(tenant_id)` would make the delete of a referenced row fail. The legacy backfill of a pre-directory scope row's `slug`, `kind` and `name` now runs inside the restore's transaction, so a refusal anywhere leaves the directory as it was.

  New kernel exports: `loadDirectoryDump`, the load sequence both adapters' directory restores run, `assertDirectoryTablesBuilt` and `LEGACY_SCOPE_ROWS_BACKFILL`. `spineColumnAdditions` and `spineRowsInsert` now serve any table the host built. A dump naming one of SQLite's own tables, or on the hosted adapter one of workerd's (`_cf_*`), is refused by name too. On the hosted adapter, a table the dump would widen past a Durable Object's 100 columns (this code's own plus the dump's unknown ones) is refused with a sentence rather than SQLite's error. `pnpm lint:spine-ddl` now holds every directory table's additive column to nullable with no DEFAULT, not only the spine's, since a restore may have added it bare first. New `@substrat-run/contract-tests` export: `directoryRestoreSuite`, which restores every shape each directory table has had.

- 8236531: A refused lifecycle move is now recorded. When an operation fails because `assertTransition` refused the move, the kernel writes the attempt to its own table after the rollback, the way a denied permission is recorded. The row holds the record, the state it was in, the operation, where that operation leads when it is legal, who tried, and in which call.

  `assertTransition` takes the record as an optional last argument (`{ entityType, entityId }`), and the work-order and booking engines now pass it. The HTTP response to a refused move is unchanged.

  The process map's lifecycle read now also returns the window's refused moves.

### Patch Changes

- Updated dependencies [65a0690]
- Updated dependencies [b53ecff]
- Updated dependencies [8236531]
  - @substrat-run/kernel@0.130.0
  - @substrat-run/contracts@0.130.0

## 0.129.0

### Minor Changes

- b213bfc: A directory restore now builds the directory's `_substrat_*` tables from the running code's own schema and takes only the rows from the dump (#1898), as a scope restore has since #1883. Before, it replayed the dump's `CREATE TABLE` for these tables too, and the directory holds `_substrat_tenant_tuples` and `_substrat_roles`, which every tenant-level permission check reads. A dump declaring their columns `COLLATE NOCASE` made a tenant-level grant or role match without case. The rules are the scope restore's: a column the dump lacks takes the default; a column this code does not know is kept as a plain untyped column, lowercased, with its values; a column named for SQLite's rowid is refused; a `_substrat_*` table this code does not build is refused, naming every such table. The schema pass runs inside the restore's transaction, before any row goes in, so a refused dump leaves the directory as it was. A dump taken before the schedule switch's record existed gets that record backfilled from its own admin log inside the same transaction, so a backfill that fails rolls the restore back instead of committing it without the record.

  A table a restore replays may no longer declare a foreign key to a `_substrat*` table (case-folded, whatever the quoting, with or without comments between `REFERENCES` and the name). With foreign keys enforced, the kernel's own writes to that spine table (a revoke, a restore's re-point) could otherwise fail on the vertical's rows. Every dump check refuses it: the scope and directory restores on both adapters, and `substrat scope pull` / `restore`. The same rule holds a module's own SQL: `ctx.sql` refuses such a statement as a `forbidden` `spine_write`, and so does every migration a scope applies, which then fails the scope closed with the migration recorded as the failure.

  The SQL scanner the spine guard reads statements with, and the spine prefix, now live in `@substrat-run/contracts` (`tokenizeSql`, `SPINE_PREFIX`, `namesSpineTable`, `referencedTables`, `referencedTablesIn`), so the guard, the dump checks and the CLI's foreign-key ordering of a dump read `REFERENCES` one way. The CLI's own regex missed a target behind a comment. New kernel exports: `assertNoSpineReference`, `SYSTEM_SWITCHES_TABLE` and `dumpCarriesSystemSwitches`. A directory dump carrying a table in the search index's namespace is refused too, since a directory has no search index. `pnpm lint:spine-ddl` holds the directory's additive spine columns to the same nullable-with-no-DEFAULT rule as a scope's.

### Patch Changes

- 6f532ef: A scope's dump and restore no longer skip a table whose name merely looks like SQLite's reserved `sqlite_` prefix. The filter read `name NOT LIKE 'sqlite_%'`, where `_` matches any character, so a table called `sqlitedata` or `sqlite1` was left out of the export and survived a restore's drop sweep. It now reads `NOT GLOB 'sqlite_*'`, which matches the prefix literally. The directory dump and the CLI's scope read had the same filter.
- Updated dependencies [b213bfc]
  - @substrat-run/contracts@0.129.0
  - @substrat-run/kernel@0.129.0

## 0.128.0

### Minor Changes

- 260fb5a: A declared lifecycle can now be read back as what actually happened. `readLifecycleFlow` replays one entity type's events against its lifecycle declaration and answers the process map's numbers:

  - how many times each edge was taken, and by what kind of actor; a declared edge nobody took is listed at 0, and a move the declaration does not have is kept apart;
  - how many instances are in each state now;
  - median and p90 time in state;
  - the instances stuck longest;
  - the funnel from the initial state.

  It is exposed as the `lifecycleFlow` platform read, through the vertical's new `/internal/lifecycle-flow` route and the control plane's `lifecycle-flow` route, and logged like every other scope read. A state is taken from the event's payload when it carries the lifecycle field and holds no personal data, and inferred from the declared edge otherwise. The replay is bounded and says so when it stops early. A vertical serves the read once it is pushed on this release.

- 4ba2a52: An owner hand-over. Platform staff can now move an instance's owner seat to another member with `POST /tenants/:tenantId/scopes/:scopeId/owner-transfer`. The vertical moves its owner of record, seats the new owner, then revokes the old one. Before this, the owner of record never moved, so if the successor was later revoked and the scope locked out, the lockout repair re-seated the original owner. It now re-seats whoever the record names. The new owner must already be a member who holds a role in the instance, and a second hand-over is refused while one is unfinished; resending the unfinished one completes it, and a repeat after that changes nothing. One that can no longer finish, because the new owner was removed after it started, is refused on every resend; staff close it with `abandon: true`, which seats and revokes nothing. A re-provision now seats the owner of record rather than the principal the platform minted at install. A vertical opts in with vertical-host's new `transferOwner`, `completeOwnerTransfer` and `abandonOwnerTransfer` hooks (vertical-auth's `IdentityDO` methods are the reference); without them the route answers `501`. Every attempt is on the admin log as `transferOwner` rows naming both principals.
- f79e8ba: A scope restore, fork or preview carry now builds every `_substrat_*` table from the kernel's own schema and takes only the rows from the dump (#1883). Before, it replayed the dump's `CREATE TABLE` for these tables too, so a dump could change the schema the permission checker reads. A dump declaring `_substrat_tuples.object` as `COLLATE NOCASE` made a grant on `aiTurn:x` also answer for `aiturn:x`. The rows go in by column name:

  - a column the dump lacks takes the kernel's default, so a dump taken before a column existed still restores. `_substrat_schedule_state.kind`, which is part of that table's key, is derived from the row the way the wake-time rebuild derives it;
  - a column the kernel does not know, from a newer kernel's dump, is kept: it is added as a plain untyped column (no type, collation, constraint or default), with its values. It cannot change how the columns the permission checker reads compare. A later kernel that adds the column for real finds it already there, which is why every additive spine column is nullable with no DEFAULT (`pnpm lint:spine-ddl` now refuses one that is not). A column named for SQLite's rowid (`rowid`, `oid`, `_rowid_`, in any case) is refused instead, since a real column by that name shadows the rowid the kernel reads. An added column is spelled lowercase, as every kernel column is;
  - a restore into a node scope skips the spine tables a Durable Object's scope builds and a node scope keeps in its directory or not at all (`_substrat_roles`, `_substrat_tenant_tuples`, `_substrat_entitlements`, `_substrat_identity_links`, `_substrat_connection_keys`, `_substrat_meta`, `_substrat_migration_bookmarks`), so a DO's dump loads there;
  - any other `_substrat_*` table the kernel does not build is refused with `validation_failed`. The error names every such table and says the dump came from a different kind of host or a newer kernel. The refusal happens inside the load's transaction, so the target scope keeps everything it held.

  A vertical's own tables still take the dump's `CREATE TABLE`. A table named in the search index's namespace, in any case, is skipped like the index itself. Building the spine from the kernel covers the scope restore only: a directory restore still replays its dump's DDL. Every dump check, the directory restore's and `substrat scope restore`'s included, now also refuses a dump that lists a column twice in one table (case-folded), as it already refused a table listed twice.

  When a restore re-points scope-level grants and a moved grant meets one the dump already holds for the destination scope, the kept row is now decided by a rule (#1882). Before, the moved row always replaced the other one, including its revocation and expiry, so a revoked or expired grant could replace a live one. Now the higher-ranked grant is kept: live (not revoked, not expired) above revoked above expired, since a revocation is evidence and an expiry is not. On a tie the destination's grant stays. When two live grants meet, the one kept takes the earlier of their two expiries (no expiry counts as the latest), so a restore never lengthens a grant's life.

  `repointScopeGrants` takes a fourth argument, the time expiry is judged at. A spine table is recognised by the spine guard's `_substrat` prefix without regard to case, the way SQLite resolves a table name, so `_Substrat_tuples` cannot bring its own DDL either. New kernel exports: `isSpineTable`, `assertSpineTablesBuilt`, `dumpRowsInsert`, `spineColumnAdditions`, `spineRowsInsert`, `KernelColumnsOf` and `SCHEDULE_STATE_KIND_OF_OP`. New `@substrat-run/adapter-sqlite` export: `DO_SCOPE_ONLY_SPINE_TABLES`.

### Patch Changes

- Updated dependencies [260fb5a]
- Updated dependencies [4a53af7]
- Updated dependencies [4ba2a52]
- Updated dependencies [f79e8ba]
- Updated dependencies [ba75c81]
  - @substrat-run/contracts@0.128.0
  - @substrat-run/kernel@0.128.0

## 0.127.0

### Patch Changes

- Updated dependencies [2f1e5f5]
- Updated dependencies [b6248b0]
  - @substrat-run/kernel@0.127.0
  - @substrat-run/contracts@0.127.0

## 0.126.0

### Minor Changes

- 6d57761: An operation can now move an entity to a different parent: `ctx.relink(child, from, to)` (#1864). Access follows the move. A grant above the old parent stops reaching the entity, a grant above the new one starts, and no check in between sees the entity without a parent. Before, the only option was a second `ctx.link`, which added a parent. The grant above the old parent then kept reaching the entity after every move.

  `ctx.relink` checks no permission, the same as `ctx.link`. The operation checks the child, `from` and `to` in its own vocabulary before calling it. The kernel refuses:

  - a `to` whose relation is not declared in `entityRelations`, the rule `ctx.link` already applies (`validation_failed`)
  - a `to` that is the child itself or lies beneath it, since the move would make the child its own ancestor (`validation_failed`)
  - a malformed or reserved ref at any of the three ends (`validation_failed`)
  - a `from` that is not a current parent of the child (`conflict`)
  - any call from a read-only impersonation session

  Moving to the parent the entity already has does nothing. An entity with several parents keeps the others. The old edge is marked revoked rather than deleted, but the lasting record of the move is the event: one `entity.relinked` event on the child (`{ child, from, to }`), stamped with the operation's actor, authorization and operation name. It is transactional with the operation, so a relink in an operation that throws never happened, and neither did its event. New exports: `ENTITY_RELINKED`, `entityRelinkedPayload`, `ENTITY_LINKED` and `entityLinkedPayload` from `@substrat-run/contracts`, and `createEntityEdgeVerbs` from `@substrat-run/kernel`.

  **`ctx.link` changed in two ways.** Linking to a parent the entity was moved away from brings that edge back, and records it as one `entity.linked` event on the child (`{ child, parent }`), because access that had stopped resumes. Before, the link was silently ignored, so it granted nothing. A first-time link still emits nothing. Both verbs leave the edge permanent: an expiry on it, which only a restored dump can carry, is cleared, silently when the edge was still live. An undeclared relation is now refused with `validation_failed` (HTTP 400) and a message starting `ctx.link: undeclared entity relation`, where before it was a plain error.

  **`ctx.emit` refuses the event types the kernel writes itself**: `attachment.added`, `attachment.removed`, `capability.minted`, `capability.revoked`, `capability.exercised`, `entity.relinked` and `entity.linked`, with `validation_failed`. Before, an operation could emit any of them and forge a move, a share or an upload that never happened. The kernel still writes them. The kernel's own writer also refuses any type missing from that list, so a new kernel event cannot be left forgeable. Module code shares a worker with contracts, so the list the checks read is private: nothing exported can be changed to unlock a type. New exports: `KERNEL_AUTHORED_EVENT_TYPES` (a frozen copy), `isKernelAuthoredEventType`, `assertModuleEmittableType` and `assertKernelAuthoredType` from `@substrat-run/contracts`.

### Patch Changes

- c78e713: Restoring, forking, snapshotting or carrying a scope onto a new version now re-points only the scope-level grants of the scope the copy came from (#1869). Before, it re-pointed every stored grant whose object started with `scope:` in any letter case, so an entity-narrowed grant stored on an entity typed `Scope` or `SCOPE` (possible before #1856) became a grant on the whole destination scope. Such grants now keep their entity.

  A copy the platform exported itself (a fork, snapshot, preview, carry onto a new version, adoption or rebind) moves exactly the grants on its source scope and nothing else, so a carry, whose source is its destination, moves nothing. A copy a caller supplies (a restored backup, an uploaded file) does the same when it holds a grant on the scope it says it came from. When it does not, or names no source (as when `substrat scope restore` loads a local world), the old rule applies without case folding: `Scope:` and `SCOPE:` objects stay put, and an entity typed exactly `scope` still moves, since nothing tells it from a scope grant there (the write verbs refuse that type since #1856). A supplied copy that holds grants on its source and also on a third scope, neither its source nor its destination, is refused with a message naming them, and the target keeps what it held. In a platform copy such a grant authorized nothing where it came from, and it is left as it is. A dashboard upload passes the uploaded file's own `scopeId` as that source when it is a scope id, as a separate `sourceScopeId` beside the dump (the restore route and `ScopeHost.restoreScope` accept it), so an upload of another scope's export re-points exactly; the dump's own ids are unchanged. `/internal/restore` accepts an optional `sourceScopeId` and `exact` (refused together without a source), and the control plane sends them on every restore, adoption, rebind, preview fork and carry. A vertical built on an older `@substrat-run/vertical-host` ignores them and keeps the old rule until it is re-pushed.

  A kernel namespace (`principal`, `org`, `tenant`, `scope`, `role`, `connection`, `capability`, `system`, `vertical`, in any case) is now refused as an entity name by `defineEntities` and `emitModel`, as an entity type in a manifest's `entityRelations`, `attachmentTargets`, `liveTargets`, `searchables`, `lists` and `ui.entityViews`, and as an `entityGrants` shape in a pushed deploy manifest or a manifest published through `POST /verticals/:slug/versions` (a version already stored stays readable). So a module finds out when it emits its model or registers, not at its first `ctx.link`. A name that only starts with one, such as `scopeItem`, is fine.

  The connection-grant read-back (`connectionGrantsInScope`) now matches `connection:` and `granted:` case-sensitively, and the permission walk holds every tuple its readers return to the requested relation prefix exactly, so a relation spelled `Role:` expands no role.

  New exports: `RESERVED_NAMESPACES` and `isKernelNamespace` from `@substrat-run/contracts`, `repointScopeGrants` and `RepointSource` from `@substrat-run/kernel`, and `scopeRepointContractSuite` from `@substrat-run/contract-tests`.

- Updated dependencies [6d57761]
- Updated dependencies [c78e713]
- Updated dependencies [e1526a0]
  - @substrat-run/contracts@0.126.0
  - @substrat-run/kernel@0.126.0

## 0.125.0

### Patch Changes

- e8d4860: An entity-narrowed permission check that walks through a camelCase entity type (`aiTurn`, `widgetSession`) now answers instead of throwing (#1856). The tuple grammar `objectRef` accepts an upper-case letter in the namespace half; nothing it accepted before is refused. Edges and grants already stored on a camelCase type (from `ctx.link`, `ctx.grant`, `HostAdmin.grant`, `grantEntityLocal`, or a capability's root) now take effect, where before a check that reached them threw. An event's `authorization[].grant` (K-34) takes the same grammar, so an operation authorized through a grant on a camelCase entity now records that grant and emits. Before, the event failed its own envelope parse and the operation failed. The envelope schema only widens: every value it accepted before still parses.

  `ctx.link`, `ctx.grant`, `ctx.capabilities.mint`, `HostAdmin.grant` and `HostAdmin.grantToOrg` narrowed onto an entity, and `grantEntityLocal` now refuse a malformed entity ref when it is written, with `validation_failed` (error name `Substrat.validation_failed`, HTTP 400). A ref is malformed when its `entityType` is empty or has anything other than letters, digits, `_` and `-` (a colon, whitespace, a dot, non-ASCII), or its `entityId` is empty or has whitespace. An `entityType` that is one of the kernel's namespaces (`principal`, `org`, `tenant`, `scope`, `role`, `connection`, `capability`, `system`, `vertical`) is refused too, in any case; a type that only contains one, such as `scopeItem`, is fine. `ctx.revoke` does not check the grammar, so a grant stored earlier can still be removed. Refs already stored are not rewritten, and every stored ref the walk could read before still reads the same way. New export: `entityObjectRef` from `@substrat-run/contracts`.

- 9ebacee: `mountLiveReads(app, { live, subscriber })` in `@substrat-run/vertical-host` mounts a vertical's live-read route, `GET /api/live` (#1859). A request that is not a WebSocket upgrade gets `426` with `x-substrat-live: not-an-upgrade`. It refuses a handshake whose `Origin` is not the request's own origin with `403`, before the host is asked or `subscriber` is called. A handshake with no `Origin` goes through. On a host with no `liveReads` (the pure SQLite host) it answers `501` with `x-substrat-live: poll`. `subscriber` resolves the caller from the vertical's own session, and `null` is `401`. `path` moves the route. `LIVE_MODE_HEADER`, the `LiveRefusal` type and `isUpgradeRequest` are now exported from `@substrat-run/kernel`; `@substrat-run/adapter-cloudflare` takes them from there, and its own names and values are unchanged.
- a3be733: A live-reads subscriber's keep-alive ping (#938, `pingMs: 45_000`) is now answered by the
  runtime's `setWebSocketAutoResponse`, set once per scope Durable Object, instead of waking the
  object to run `webSocketMessage`. Before this, an idle tab still watching a scope kept its
  Durable Object warm every 45 seconds for no reason — the ping carries no information the
  handler acts on, only `pong` back. The `webSocketMessage` `'ping'` branch stays as a documented
  fallback for an older client build. Not included: the issue's optional client-side "close the
  socket while the tab is hidden" — that is a `demos/ticket0/app` change and belongs with #1856's
  work in that area, not this one.
- Updated dependencies [e8d4860]
- Updated dependencies [9ebacee]
  - @substrat-run/contracts@0.125.0
  - @substrat-run/kernel@0.125.0

## 0.124.0

### Minor Changes

- 90d0f02: `ctx.log` — a structured logger for module code (#1746, #1747). `ctx.log.info('reply to {ticketId} sent', { ticketId })` writes one JSON line. The host stamps it with the tenant, scope, operation, invocation id and the kind of subject the code ran as. The line also carries the template it was written from, so every line from one call site shares it. That is what the log patterns and operation filters planned in #1747 will read; this release only writes the lines. Consumers get it too, and their lines say `system` and name no operation. A call never throws: oversized values are trimmed, non-primitive fields are stringified, and a capability secret minted in the same call is withheld. Lines are not transactional, so a rolled-back operation's line is kept. `SqliteScopeHostOptions.logSink` redirects the lines (a test passes a collector); the default, and the Durable Object host, write them to the console. Both adapters pass the new `moduleLogContractSuite`.
- 02942e0: `GET /platform-requests/backlog` now also reports how many platform requests are still waiting (#1840). Until now it counted only the requests the platform had given up on, because a waiting request lives in its app's own storage and nothing indexed it across the fleet. The platform's scheduled sweep already visits every active app to deliver those requests, so each pass now records what it found as one sweep-run row: a new `platform-request` kind, unit `fleet`, with the pass's totals in a new `platformRequests` field. The route reads the newest of those rows and returns `pending: { count, asOf, floor }`, where `asOf` is when that pass ran. The count is only as fresh as the last pass. `pending` is `null` when no pass is on record, which is a different answer from `0`. `floor` is true when that pass could not reach every app, so the real number may be higher: an app whose drain failed, an app skipped because its migration failed (counted as `skipped` in the totals), or an app with no deployment to reach (`unreachable`). The existing fields are unchanged. An app cannot write this row: a batch of sweep results sent from an app's own storage that claims the `platform-request` kind is refused.
- 931b8d6: The invocation log line is now a per-request record (#1746). Alongside tenant, scope, status and duration it carries the request's level, the operation that ran, the kernel problem code of a failed call, which kind of subject it ran as, the version that served it, and the event types and entities the operation itself emitted. Every field is additive; an unfilled one is `null`, never a guess.

  Two kernel surfaces make that possible. `ScopeStub.subjectKind` names the kind of subject a stub acts as (`principal`, `connection`, `system`, `capability`, `vertical`), decided by the door that minted it. `InvokeOptions.onEmitted` reports, after a commit, the events the operation emitted — not its consumers', not a rolled-back sub-transaction's, and nothing for a failed call or an idempotent replay. Both adapters pass the new `emittedReportContractSuite`.

  MCP tool calls now fill in the same record and stamp their events with the invocation id, as HTTP operations already did. A vertical picks all of this up by updating its Substrat packages and re-pushing; no code change is needed.

### Patch Changes

- ee686d2: A module switched off while its scope is being rewound to a point-in-time bookmark now stays off after the rewind lands. Before, the rewind held only the modules that were off when it started. A switch pulled during its three-second wait was written into storage the rewind then discarded, and the deployment ran that module's schedules until the platform's next sweep switched it off again. Now that switch joins the rewind's hold, and the rewind waits until the joined module has been held for a full three seconds before it rewinds. Each late switch can add up to about three seconds. If switches keep being pulled for longer than three extra waits, the rewind is refused: nothing is rewound, the switches stay off, and the rewind can be retried. Two narrow cases remain, each a few milliseconds long. A switch pulled just before a rewind takes effect is held, but for less than that wait, so a schedule pass that read the hold moments earlier can run the module once. And on a scope with nothing switched off when the rewind starts, the rewind does not wait at all, so a switch pulled in the moment before it takes effect is not held, and the module runs until the platform's next sweep switches it off.
- 558f103: `_substrat_schedule_state` now carries an `invocation_id` column (#1525). When a due schedule runs — whether the operation succeeds or is denied — its row records the same id stamped onto the outbox events, deliveries and denials that call produced, so all of them can eventually be read back as one request. A schedule still inside its cadence window, or a switched-off pass, writes no row at all, so it keeps whatever id the schedule's last real run left there (or no row, if it has never fired). Only two cases are actually null: the freshness evaluator's own verdicts, since they never invoke anything, and any row written before this release. An existing scope picks up the column automatically on its next wake; nothing needs to be re-provisioned or re-pushed. Nothing reads the column yet — this is the storage half only, and it does not appear in Workers Logs or the dashboard.
- Updated dependencies [90d0f02]
- Updated dependencies [02942e0]
- Updated dependencies [931b8d6]
- Updated dependencies [558f103]
- Updated dependencies [45421e8]
  - @substrat-run/kernel@0.124.0
  - @substrat-run/contracts@0.124.0

## 0.123.0

### Minor Changes

- ae19d01: The event explorer now groups by a payload field only over events whose PII class is `none`. Before, grouping by a field such as `email` or `body` gave one row per person or per message. Events classed as pseudonymous or direct personal data are now left out of the rows and counted separately, in a new `withheldPersonal` number beside `erased`, so you can see how many were left out. An event with an unrecognised class is left out too. For a payload grouping, the event total is now the grouped events plus `erased` plus `withheldPersonal`. Grouping by event type, operation, actor, version, entity type, PII class or invocation still counts every event.

  The class belongs to the whole event, not to one field, so an event classed `none` that carries personal data anyway is still grouped. The explorer is also not the only way to read the outbox: the SQL console and the table browse read the same events and are not narrowed by this change.

  An app pushed with Substrat packages from before this release cannot withhold anything itself, so the control plane no longer passes on its payload groupings. It answers with no rows, counts every event that was not erased as withheld, and sets `withheldReason` to `vertical-predates-rule`. Grouping that app's events by type or any other built-in dimension still works. Pushing the app again is not enough on its own, because its version ranges do not reach this release: update the app's Substrat packages to this release, then push it.

  The access log entry for an event-explorer read now records `withheldPersonal`, and `withheldReason` when it is set, so an audit shows what a read held back.

  In the dashboard's Logs › Events view, a payload grouping shows how many events were withheld as personal data, and says so plainly when all of them were. For an app on older Substrat packages, it says that payload groupings are unavailable until its packages are updated and it is pushed again.

- 30b09c6: A module switched off with the schedule kill switch now stays off, without a gap, when its scope's storage is wiped or restored from an older backup dump. Before, the scope was re-provisioned first and the switch was put back in a second call, and a scheduled run could land in between. Now the reconcile, provision or dump restore that brings the scope back also switches the recorded modules off, in the same step. This applies only to the scope being provisioned or restored. It does not cover a point-in-time rewind of a scope (#1819): the module can still run until the platform's next sweep. A vertical gets this once it is redeployed on this release. Until then the platform still switches those modules off after the call, as it did before.
- 970c9e5: A module switched off with the schedule kill switch now stays off when its scope is rewound to a point-in-time bookmark from before the switch was pulled. Before, the rewind brought the module's schedules back, and the deployment ran them until the platform's next sweep switched the module off again, which could take about 15 minutes. Now the rewind holds the modules the scope had switched off, and their schedules stay off until the switch is back in the scope. That happens when the platform re-asserts it or reconciles the scope, or when an operator switches the module back on. One exception: if the deployment cannot read the hold, and has not read it earlier in the same sweep pass, that pass runs the schedules, and it reports the failed read. The module then runs until the platform's next reconcile switches it off, as before this change. A rewind of a scope with a module switched off takes about three seconds longer. A vertical gets this once it is redeployed on this release. Cloudflare only: the SQLite host has no point-in-time rewind.

### Patch Changes

- 6b3cb45: A Durable Object's SQLite holds at most 100 columns in a table and in a result set, and the SQLite adapter now refuses the same, so a vertical's own suite sees what a hosted scope sees. A module query returning more than 100 columns, and a migration that leaves a table wider than 100 (from `CREATE TABLE` or `ADD COLUMN`), fail with the Durable Object's own messages; the migration is rolled back and the scope fails closed. Restoring or forking a dump that holds a table over the limit onto a Durable Object is refused up front, with a sentence, instead of failing partway through with a bare `SQLITE_ERROR`. Restoring the same dump on the SQLite adapter still works. `DO_SQL_LIMITS.columns` is the new limit.

  A SQLite-adapter scope that already holds a table over 100 columns (a generated column and an fts5 table's hidden columns count, as they do on a Durable Object) will fail its next migration, with a message naming the table, because the check judges every table after each migration.

- d423d10: A tenant-wide system grant for a module is now refused while the schedule kill switch has that module switched off on any scope of the tenant. Before, only a grant on one scope was checked, and a tenant-wide grant reached every scope, switched-off ones included. The refusal names the scopes that hold the module off; restore them first, and the same grant is accepted. A grant that already existed when a scope was switched off is not yet taken back by the switch (#1823).
- 3b28c46: A CP-less deployment now answers "do I serve this scope for this tenant" from an explicit `provisioned_for` receipt that provisioning, reconcile and a restore's repair write, instead of inferring it from role rows. A scope holding a receipt for another tenant is refused whatever role rows it carries. A scope provisioned before the receipt existed keeps the role-row inference until its next projection writes one, and a restore drops the receipt its dump carried. A projection for a tenant other than the receipt's is refused (409 over the wire), the fan-out reports the scopes that refused after the others have converged, and an unarchive through a tenant the scope does not belong to is refused before it writes anything.
- Updated dependencies [f56e9eb]
- Updated dependencies [6b3cb45]
- Updated dependencies [ae19d01]
- Updated dependencies [30b09c6]
- Updated dependencies [d423d10]
- Updated dependencies [bd8f408]
  - @substrat-run/contracts@0.123.0
  - @substrat-run/kernel@0.123.0

## 0.122.1

### Patch Changes

- @substrat-run/contracts@0.122.1
- @substrat-run/kernel@0.122.1

## 0.122.0

### Minor Changes

- 0803833: Moving one app onto a version that stops exporting an event type another app in the same tenant imports is now refused, the same way a promote already is. Before, updating one app could stop another app's events arriving, and nobody would have agreed to that.

  A move is either of the two things that decide what code an app runs: binding it to a version, or routing it onto (or off) its vertical's serving script, which is what adopting a legacy app does before its version ever changes. Both are judged by the code the app runs before and after. An app that stays on the serving script runs the served version whatever its pointer says, so re-pointing it is never refused; the promote that replaced that script already judged every tenant. A fork, a preview, an app still provisioning, and an app's first bind are never refused either. A move to another vertical (`rebind-vertical` across lineages) is not judged, which is a known gap.

  The refusal counts what would break. Pass `acknowledge: { exportBreak: true }` to move anyway, and the admin log records it.

  - The control plane's bind (`POST /tenants/:t/scopes/:s/version`), `adopt-serving` (per app and vertical-wide) and `rebind-vertical` take `acknowledge`, ask before moving any data, and refuse with the affected apps listed. `GET /tenants/:t/scopes/:s/binding-impact?versionId=` asks the same question without moving anything.
  - A private vertical's promote passes its export-break acknowledgement on to the apps it adopts, and its impact (`promote-impact` and the promote's own refusal) names what adopting each app still on an older version would break. Without the acknowledgement such an app is left where it is, every other app still moves, and the promote says which were left.
  - `substrat scope bind`, `scope adopt-serving` and `scope rebind` take `--ack-export-break` and print the affected apps.
  - The dashboard's Update and Bind list the affected apps in a confirm and send again acknowledged. A refused Update leaves nothing on the Activity trail, and an acknowledged one says it was acknowledged.
  - A version that is not admitted is refused as that before any acknowledgement is asked for.

  `HostAdmin` gains `bindingImpact(actor, tenantId, scopeId, versionId, opts?)`, which lists the apps a move would break (`opts.servingRef` for a routing move). `bindScopeVersion` and `setScopeServingRef` gain `acknowledge` in their options. Anything that implements `HostAdmin` needs the new method. The kernel exports `bindExportBreaksOf` and the refusal helpers, and `exportBreaksOf` takes an optional `tenantId`.

- 3a3338d: A version's SQL migrations are now stored apart from its deploy manifest. Reading a version no longer moves its SQL. Admitting, promoting, binding and serving a version read only the manifest, and the promote review reads the SQL on its own.

  `substrat push` sends the same manifest as before. The control plane takes the `migrations` field out when the version is published, stores each migration as its own row, and keeps the manifest without it. As before, `substrat push` leaves off a set over the limits (2000 migrations, 512 KiB of SQL) with a warning, and the deploy endpoint refuses one before anything is uploaded. A version published any other way with such a set, or with one not shaped like migrations, still publishes without it, and the promote dialog says the SQL is not available and asks for the acknowledgement.

  Versions pushed earlier are moved over in the background, a few at a time, and read correctly while they wait. A version pushed before manifests carried migrations still reads as "SQL not available", never as "no migrations". A directory restored from a backup taken before the move is moved again.

  `HostAdmin` gains `versionMigrations(actor, verticalSlug, versionId)`, which returns one version's migrations in the order the host runs them. It returns `null` for a version with none to show. Like `versionManifest`, it refuses a version of another vertical. Anything that implements `HostAdmin` needs the new method.

### Patch Changes

- 1e326dd: Fixes the event drain on the hosted adapter. A Durable Object refuses a statement with more than 100 bound parameters, and marking a drained batch bound one parameter per event. The default batch is 200, so on a real Durable Object every default drain of more than 100 events failed and marked nothing. Reopening drained events (`redrainEvents`, up to 5000 per call) failed past 100 in the same way.

  The platform's other statements that took a list now bind it as one JSON array too. These are the fleet listing's status filter and the audit log's action filter (neither list had a length bound, because an entry may repeat), the freshness probe's event types, and the cross-vertical export read and count. The node adapter has no parameter limit on platform SQL, so these failed only on the hosted adapter. They are converted on both, so the two adapters keep running the same statements.

  Every converted statement is checked on workerd for behaviour past the limit. `contract-tests` drains, stamps and reopens 350 events in one scope, and filters the fleet and the audit log by 151-entry lists. The freshness probe and both export statements are run with 150 event types. The query plan is compared with the one-parameter-per-entry form's for three statements only: the export read, the export count and the drain-stamp count. Each uses the same index as before, on a scope with no table statistics. The other statements are checked for behaviour only. Once `ANALYZE` has run on a scope, the export read chooses a slower plan than the old form did; it returns the same rows (#1787).

- Updated dependencies [0803833]
- Updated dependencies [1e326dd]
- Updated dependencies [3a3338d]
  - @substrat-run/contracts@0.122.0
  - @substrat-run/kernel@0.122.0

## 0.121.0

### Minor Changes

- a235648: Cross-vertical events now reach hosted verticals, and arrive in seconds rather than at the next sweep (#1705).

  `@substrat-run/vertical-host`'s platform surface gains three platform-secret-gated routes: `POST /internal/exported-events` (the producer's release after a watermark), `GET /internal/import-state` (the consumer's imports and watermarks) and `POST /internal/import-events` (a batch, applied under the watermark's compare-and-set). They call three new optional `VerticalScopeHost` members: `exportedEventsLocal`, `importStateLocal` and `importEventsLocal`. A host without them answers 501, naming the redeploy.

  `@substrat-run/adapter-cloudflare` implements the three far ends. Before answering, each proves the scope was provisioned in this deployment for this tenant, and refuses `conflict` otherwise. A CP-less deployment has no directory, and an unprovisioned Durable Object would answer with a plausible empty result. The coordinator also fires the new `ScopeStubOptions.onExportedEvents` when an invoke commits an exported type.

  `@substrat-run/control-plane-api` adds `VerticalClient.exportedEvents`, `importState` and `importEvents`. A deployment that predates the routes (a 404, or its SPA shell) is a 501 that says to redeploy, so it is never an empty answer. It also adds `hostedCrossVerticalReach`, the control plane's reach for the phase. That reach decides which scopes to call from the version registry, so a fleet with no importer makes no `/internal` call. A consumer's `imports` reach the registry only from `substrat` CLI **0.34.0** on. A version pushed by an older CLI reads as importing nothing, and its scopes are not asked until it is pushed again. A version the registry cannot answer for (an unknown version, an unparseable manifest, or a scope bound to no version) keeps its scopes as candidates. They are asked once per sweep tick, never on a kick, and it is reported.

  `@substrat-run/kernel` adds `EXPORTED_EVENTS_HEADER`, `ScopeStubOptions.onExportedEvents`, and `kickFlags(setHeader)`, which returns both kick callbacks for a worker to spread into `getScope`'s options. It also adds `runCrossVerticalFrom`, which runs one producer's outgoing edges for the router kick; `registryImportCandidates`, the registry-backed narrowing; and a `{ from }` hint on `CrossVerticalReach.candidates`. `@substrat-run/adapter-sqlite` fires `onExportedEvents` too. `@substrat-run/contracts` adds `importsOfManifestJson`, which answers `none`, `imports` or `unreadable`. The adapter-cloudflare host adds `versionImports`, the unaudited registry read the narrowing uses.

  `@substrat-run/contract-tests`: a `VerticalEventsFixture` may pass a `transport` and an `afterInstall`, which is how the suite now also runs over the hosted transport on workerd.

  The scaffold's worker wires both flags with `kickFlags`, so its responses also carry `x-substrat-exported-events`. The router passes that flag on its drain kick. The control plane then asks the producer's kick coalescer, a new `CrossVerticalKickDO`, one per producer scope, built with adapter-cloudflare's new `defineKickCoalescerDO`. The coalescer runs at most one pass per `CROSS_VERTICAL_KICK_WINDOW_MS` (5 s) per producer, plus one trailing pass per burst, fleet-wide. The control plane's wrangler config gains a `v2` migration for the class. The control plane runs the phase on its scheduled sweep, with `CROSS_VERTICAL_CONSUMERS_PER_PASS` as the per-pass cap (`0` pauses).

- 6fc9950: Cross-vertical events gain a replay lever, an edge-health view, a payload-schema rule in CI, and a promote refusal (#1705).

  **The replay lever.** `HostAdmin.moveImportCursor(actor, tenantId, scopeId, move)` moves a consumer's watermark on the edge from one producer vertical. `mode: 'replay'` re-delivers after a point (`after: null` is the whole history). It needs `acknowledge: 'rerun-handlers'`, because every importing handler runs again, and anything they send or call outside the app happens again (`REPLAY_EFFECT`). `mode: 'skip'` passes events over up to a point (`through: 'now'`). It needs `acknowledge: 'skip-events'`, and a later replay can reach back to what it skipped. A replay moves the replayed range's delivery and journal rows into the new spine table `_substrat_import_replays`, under the act's `replayId`, rather than deleting them. The producer is resolved from the directory in the consumer's tenant, never taken from the caller. `@substrat-run/control-plane-api` serves it as `POST /tenants/:t/scopes/:s/import-cursor` to staff and to the tenant's own credential, and refuses a missing acknowledgement in those words. `@substrat-run/vertical-host` adds `POST /internal/import-cursor` (optional `importCursorLocal`, 501 when absent), and `VerticalClient.importCursorMove` reaches it. On the control plane, `CloudflareScopeHostOptions.importCursorDelegation` routes the move to the deployment serving the scope.

  **Edge health.** `crossVerticalHealth(host, { actor, tenantId, crossVertical })` reads every edge of one tenant live, through the sweep's own reach: `caught-up`, `behind` (with the oldest waiting event's lag), `paused` (by the producer's grant or the consumer's door), `unresolved`, or `unavailable` when a side could not be asked. `unavailable` never renders as healthy. Each edge carries its last delivering sweep pass and the last one that did not deliver. `GET /tenants/:t/cross-vertical/edges` serves it. The dashboard shows it per app, and the console per scope, both with the lever behind a ticked acknowledgement.

  **D-22 for exported events.** `exportedEventSchemasOf(operations, eventsExportedBy(…))` derives each exported type's payload as JSON Schema, and `emitModel(…, { exports })` carries it in `model.json` (omitted when empty, so no existing model changes). `pnpm lint:export-schemas --base <ref>` compares it with the merge-base. At an unchanged schemaVersion it refuses a removed, retyped, newly required or no-longer-required field, and a schemaVersion that went down. A base the checkout lacks is exit 2, never read as a new file. CI runs it on every PR and push.

  **The promote refusal.** `promoteVersion` refuses a version that drops or re-versions an exported (type, schemaVersion) the outgoing version promised and a running consumer imports, unless acknowledged with `exportBreak` (`substrat promote --ack-export-break`). The refusal counts the break and names no tenant. `HostAdmin.promotionImpact` lists the affected apps, and the promote route returns that list with a 409: a confined caller sees its own tenant's apps and a count of the rest. `@substrat-run/contracts` adds `exportsOfManifestJson` and `exportBreak`.

- 48fea30: The schedule kill switch (#1666) is now recorded in the directory as well as in the scope,
  so a switch survives a wiped or restored scope, and the fleet can be asked what is off.

  The directory keeps one row per (tenant, scope, module) in a new `_substrat_system_switches`
  table: the position the switch was last moved to, who moved it, why, and when. `revokeFromSystem`
  writes it after the scope's switch held; `restoreToSystem` writes it before the scope moves,
  and puts it back if the move fails. Both adapters build the table from one kernel fragment,
  `SYSTEM_SWITCHES_DDL`, and backfill it once from the admin log, from the latest applied
  `revokeFromSystem` / `restoreToSystem` per module, on the run that creates it.

  `GET /system-switches` (staff and the service token only) is the fleet read: every scope with a
  module switched off, paged by `operationId`, filterable by tenant, scope, module and vertical,
  with `position=on` or `position=all` for the rest. `HostAdmin.listSystemSwitches` is the read
  underneath it.

  When the scope and the record disagree, OFF wins from either side, and the record never turns
  anything on. `HostAdmin.reassertSystemSwitches` switches every module the record holds `off` back
  off on one scope, after provisioning's seat, so the grants a wiped scope just had seated are the
  ones it tombstones and a later `restoreToSystem` gives them back. It runs after a CP-full
  `provisionScope`, after every hosted reconcile (the sweep, the repair route and the
  set-entitlements drain), and after a staff restore. For a hosted scope it reaches the deployment
  over the existing `/internal/system-switch` route, so no vertical needs redeploying. It is audited
  as a new `reassertSystemSwitch` admin action, only when something moved.

  The per-scope status read (`GET /tenants/:t/scopes/:s/system-grants`) gains `recorded` on each
  entry, the directory's position beside the scope's own, and now also lists a module the record
  holds that a wiped scope no longer reports, as `ungranted`.

  `HostAdmin.listSystemSwitches` and `HostAdmin.reassertSystemSwitches` are required members: any
  `HostAdmin` implementation outside this repository needs both.

### Patch Changes

- 45b927e: Promoting a version now shows the migrations it would run, each with its SQL.

  `substrat push` carries every module's SQL migrations in the deploy manifest: the module, the migration's version and its SQL, in the order the host runs them. That includes the index migrations nobody writes by hand, which a module's `searchables` and `lists` declare. The kernel's new `moduleMigrations` is the one list of them in order: both hosts apply exactly it, and the push reads it from the vertical's own kernel. A vertical whose kernel predates it, and whose modules declare searchables or lists, carries no SQL rather than a short list. It is a new optional `migrations` field, so earlier CLIs and stored versions keep working. A version pushed before this field existed has no SQL to show. A set too large to carry is left out with a warning, and the push still goes through: over 2000 migrations, over 512 KiB of SQL, or a manifest that carrying them would take past 1.5 MiB. That last bound is the one that matters, because the platform stores each manifest in a single database row with a limit of about 2 MB, and JSON escaping can make SQL much larger than its own size.

  A new owner-only read, `GET /verticals/:slug/versions/:id/migrations?base=<versionId>`, returns the migrations a version adds on top of another, bounded in count and size. It also lists apart any shipped migration whose SQL was edited, since a scope that already ran it will not run it again. Only the vertical's own team can read it, because migration SQL describes a schema.

  In the dashboard's promote dialog, the schema section lists each new migration by id, with its SQL collapsed underneath. For a version that carries no SQL (pushed by an older CLI, or over the size a manifest carries), it says "SQL not available for this version" and asks for the acknowledgement, whether or not the registry refuses. `substrat promote` prints the permission diff and the new migrations' SQL when the registry refuses, so `--ack-permissions` and `--ack-migrations` answer something you have read. The permission diff is the dashboard's own, now in `@substrat-run/contracts`, and a change it does not itemise (an export or import, which module declares a key) is named rather than printed as no change.

  A change to SQL migrations alone does not yet move the migration digest the registry compares, so the registry does not require an acknowledgement for it. The dashboard asks anyway, and says that it is the one asking.

  Listing a vertical's versions no longer reads each version's whole manifest, only the two fields a version record shows, so a vertical with a long migration history lists as fast as before.

- f890c1b: Return typed `not_found` errors for missing or foreign-tenant scopes across the Cloudflare adapter's scope guards, including the control plane's access and lifecycle-transition checks, preserving existing messages and validation order.
- Updated dependencies [a235648]
- Updated dependencies [6fc9950]
- Updated dependencies [48fea30]
- Updated dependencies [a6f4db1]
- Updated dependencies [45b927e]
  - @substrat-run/contracts@0.121.0
  - @substrat-run/kernel@0.121.0

## 0.120.0

### Patch Changes

- 96e0ad5: Exclude every preview-kind scope from production adoption and promotion rebinding, and return 409 for explicit preview adopt-serving requests, including already-pinned previews. Clean-room test environments now require explicit preview push or scope bind to advance instead of automatically following production. Existing production serving pins and their data are not repaired by this change.
- 1de077d: Require an active hostname, correctly paired active scope and active owning tenant for hostname resolution. Non-active lifecycle now returns no route (the router's existing neutral 404), preserving bindings for restoration. Active previews and embedded routes remain supported. This gates new directory lookups only; CP-less background/internal calls and existing connections remain outside this change.
- Updated dependencies [1de077d]
  - @substrat-run/kernel@0.120.0
  - @substrat-run/contracts@0.120.0

## 0.119.0

### Minor Changes

- bc6a6bb: A link share of a folder or a document can now deliver the files under it.

  `ScopeHost.getCapabilityAttachments(sessionToken, tenantId, scopeId)` is the attachment surface for a capability session, the counterpart of `getConnectorAttachments`. It is optional, so an adapter built before it still satisfies the interface. Both adapters implement it:

  - **Reads** (`list`, `open`) check the attachment target's `readPermission` on the file's entity, as `{ capability }`, through the same checker an invoke uses. That checks the capability's keys and its entity subtree, and re-checks that its minter can still read. The session is resolved again on every call, so a revoke or an expiry refuses the next download. A read never takes a use.
  - **Writes** (`upload`, `remove`) are refused, even when the capability carries the write key, and the refusal is recorded in the denial log against the capability. No bytes reach the blob store. The refusal is the kernel's `capabilityAttachmentWriteRefused`.
  - **A capability minted with `operations` can't read attachments.** No attachment verb is an operation it could have listed, so those reads are refused as `forbidden`.

  `@substrat-run/vertical-host` adds `mountLinkShareDownload` (`GET /api/capability/attachments/:attachmentId`) and `linkShareAttachments`. Both use `linkShareStub`'s precedence: the `sb_capability` cookie first, then the signed-in visitor. A host without `getCapabilityAttachments` refuses a request carrying the cookie instead of answering as the visitor. The download is sent `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` and a `sandbox` content security policy, always as `Content-Disposition: attachment` (`attachmentDisposition`).

  `@substrat-run/contract-tests` adds `capabilityAttachmentContractSuite`, and its capability fixture now declares attachment targets on `doc` and `folder`.

- 84b5fe2: Every connector call now becomes one data point, so connection health has a trend and not only a last line.

  `@substrat-run/kernel` adds `connector-calls.ts`: the `ConnectorCallRecorder` interface, a no-op default, and `analyticsEngineConnectorCallRecorder`, which writes one Analytics Engine point per call and counts the writes it drops. The record is keyed by OpenTelemetry semantic-convention names: `substrat.tenant.id`, `substrat.vertical` (the slug), `substrat.connection.provider`, `error.type`, `http.response.status_code` and `http.client.request.duration` (in seconds). `error.type` is absent on success and otherwise one of a closed enum (`4xx`, `5xx`, `other_status`, `timeout`, `network`, `_OTHER`), so no field can carry a credential, URL, body or error message. `CONNECTOR_CALL_DATA_POINT_LAYOUT` publishes which Analytics Engine position holds each name, and only grows. `recordConnectionUse` also accepts optional `durationMs`, `status` and `timedOut`, and `settleConnectionUse` builds that settlement from a response or a thrown error.

  `@substrat-run/adapter-sqlite` and `@substrat-run/adapter-cloudflare` take an optional `connectorCalls` recorder, which defaults to the no-op. Each host records a call where it settles the health line, using the identity on the connection row. The call to the recorder is fire-and-forget: it is never awaited, and a throw is swallowed. The connection's `fetch` now times each call.

  `@substrat-run/control-plane-api` adds `GET /connections/calls?hours=&provider=`, a staff and service read of calls and errors per provider, bucketed and sampling-weighted, for up to seven days. Tenant and builder credentials are refused, and the route answers 501 until `createCfObservabilityReader` is given a `connectorCallsDataset`.

  The Scrive, Fortnox and Planima connectors time the calls they make on their own connections, so those calls carry a duration too.

- 929ec09: A vertical can receive another vertical's events in the same tenant (#1705).

  The producer declares what may leave, as `events.exports: [{ type, schemaVersion, readPermission }]`. `eventsExportedBy(ops, { type: key })` derives this from the operations' `emits`. It refuses any type that an operation classifies other than `piiClass: 'none'`, any type no operation emits, and any type emitted at two versions. The consumer declares what it takes, as `events.consumes: [{ from: '<vertical slug>', type, schemaVersion }]`. Its handlers go in a new `ModuleRegistration.imports` map (slug → type → handler), never in `consumers`. That way, a host that predates this reads the `from` entry as an inert local consume and does not wire the handler as a local consumer.

  `@substrat-run/contracts` adds `consumedEventRef`, `eventExport`, and the wire schemas for an edge: `exportReadInput`, `exportedEvent`, `exportedBatch`, `withheldEvent`, `importState`, `importBatch` and `importResult`. The permission registry gains optional `exports` and `imports`, omitted when empty so no existing `digests.permission` moves. `sweepRunKind` gains `vertical-events`. The cause walk has a new terminal, `imported`, with `causeChain.imported` saying where the chain continues. `ImportedEvent` is the crossed fact: id, type, version, time, entity and payload. It never carries the producer's actor, authorization or impersonation.

  `@substrat-run/kernel` adds three required members, so every implementation of `HostAdmin`/`ScopeHost` needs them:

  - `HostAdmin.readExportedEvents` is the producer's release. The producer's own exports decide what leaves, the receiver's key must be held at the producer's scope, and classified, off-version, over-cap and undecodable rows are withheld.
  - `HostAdmin.importState` returns the consumer's declared imports and its watermark per producer.
  - `ScopeHost.deliverToPeer` is the consumer's apply. It runs under a compare-and-set on the watermark, one transaction per (event, module) with its delivery row, and moves the watermark last.

  The kernel also adds `runPlatformSweep`'s opt-in `crossVertical` phase, which reports every edge (`delivered`, `idle`, `paused`, `unresolved`, `stale`, `failed`) and writes a `vertical-events` sweep-run row for each edge that moved or could not run. Its cost is bounded. It calls only the scopes its reach names as `candidates`: the host's own `registeredImports()` by default, a new optional `ScopeHost` member, so a deployment that imports nothing calls no scope at all. It visits at most `maxConsumers` of those per pass (default `CROSS_VERTICAL_CONSUMERS_PER_PASS`, 100) in a rotating window, and defers the rest. It adds the shared `VERTICAL_EVENTS_DDL`, which covers `_substrat_imports` (envelope only, never a payload), `_substrat_import_cursors`, and a `(type, id)` outbox index. The kernel also exports `CrossVerticalRegistry`, the planner (`planExportBatch`, `exportReadPlan`) and the hop walk. `readDeadLetters` now lists an imported event's dead letters beside local ones.

  Both adapters implement all of it. `@substrat-run/contract-tests` adds `verticalEventsContractSuite` and its two fixture verticals, run on the pure host and on workerd.

  `@substrat-run/cli` leaves a `from` consume out of the declared event surface, since it never lands in the consumer's own outbox. The dashboard's cause view explains an `imported` ending. The console's Sweep runs view can filter to cross-app events.

- a9cfc4a: The schedule kill switch (#1666) gets a status read: "is this module switched off on
  this scope?", without the scope's own SQL console.

  `GET /tenants/:t/scopes/:s/system-grants` (staff/service only) answers, per module the
  scope holds or has ever held system authority for, `on` / `off` / `ungranted` — the
  kernel's `systemScheduleState`, the SAME predicate `runDueSchedules` gates on, so the
  read and the runner cannot disagree — and, while `off`, who switched it off, when, and
  why, from the admin log's `intent` row for the `revokeFromSystem` still in force.

  `@substrat-run/kernel` adds `HostAdmin.systemGrantsStatus` (a required member — every
  `HostAdmin` implementation, in or out of tree, needs one) and exports the enumerator it
  is built from, `systemGrantsStatus`, plus its `SystemGrantsEntry` shape. `@substrat-run/contracts`
  adds the two wire schemas: `systemScheduleEntry` (the bare position, no audit join — what a
  vertical's own deployment can honestly answer for itself) and `systemGrantsStatusEntry`
  (that plus `switchedOff`, the control plane's own answer).

  For a hosted scope the read is delegated to the deployment serving it, exactly the way
  `revokeFromSystem`/`restoreToSystem` delegate the write: `SystemSwitchDelegation` gains a
  `status` method (`@substrat-run/adapter-cloudflare`), and `@substrat-run/vertical-host`'s
  `mountPlatformSurface` adds `GET /internal/system-grants` against a new OPTIONAL
  `VerticalScopeHost.systemGrantsStatusLocal` — a deployment built before this ships still
  satisfies the interface, and the route answers 501, which `@substrat-run/control-plane-api`'s
  new `VerticalClient.systemGrantsStatus` reports as "redeploy the vertical", the same
  skew handling `systemSwitch` already gives the write (a 404, an SPA shell, or a 200 of
  the wrong shape are all read as "this deployment predates the route", never a wrong `on`).

  The admin-log join (who/when/why) happens only on the control plane — a vertical's own
  deployment holds no admin log to join against, so `/internal/system-grants` and
  `systemGrantsStatusLocal` answer the bare position (`systemScheduleEntry`) only.

- 2c65b67: One vertical can now call another vertical's operations in the same tenant. The platform identifies the calling app, so it holds no token and needs no pasted API key, hostname or outbound allowlist entry (#1706, part 1: the kernel half).

  **The target declares who may call it.** A module manifest can declare `peers`: another vertical's registry slug, the operations that vertical may invoke, and the permissions it holds while doing so.

  ```ts
  peers: [
    {
      vertical: "acme/board-room",
      operations: ["customer/list"],
      permissions: ["customer:read"],
    },
  ];
  ```

  - **The keys are seated at provisioning** as `vertical:<slug>` grants, the way a schedule's `system:<module>` grants are.
  - **`lint:permissions` renders them** in a new PERMISSIONS.md section, so widening what another app may do shows up in the reviewed permission diff. It also refuses a peer key or operation that no module declares.
  - **`operations: []` declares a receive-only peer.** It holds its keys and can invoke nothing.
  - **`permissions: []` is refused.** A peer entry that grants nothing declares nothing.

  **The caller is an actor of its own.** `@substrat-run/contracts` adds `verticalActor` (`{ vertical, scope }`: the calling app and the instance that called) to the actor union, and a `{ kind: 'vertical' }` check subject. It also adds `peer.ts`, which holds `verticalCaller`, `peerSpec`, `verticalInstance`, `verticalResolution`, `peerSwitch` / `peerSwitchResult` / `peerSwitchOutcome`, `peerCoverage`, and the `VerticalSlug` type. `adminAction` gains `revokeFromPeer` / `restoreToPeer`.

  **`@substrat-run/kernel` adds the peer door and its supporting verbs:**

  - **`ScopeHost.getVerticalScope(caller, tenantId, scopeId)`**, the sixth door. Every invoke is admitted inside the scope (`admitPeer`): the caller must be a declared peer, its switch must be on, and the operation must be on its allowlist. A refusal is `forbidden`, and it is not a K-35 denial. Inside, the operation is ordinary: checks resolve the declared grants, and events and denials name `{ vertical, scope }`. No principal crosses, and a peer cannot mint a capability.
  - **`ScopeHost.peerCovers`** reports whether a peer holds each key right now, using the checker's own answer.
  - **`HostAdmin.resolveVerticalInstance(tenantId, vertical)`** finds "the instance of vertical Y in tenant T". It applies one rule, `resolveVerticalInstanceFrom`: a primary, active scope of that tenant, exactly one. Otherwise the answer is `not-installed` or `ambiguous`, never a guess.
  - **`HostAdmin.revokeFromPeer` / `restoreToPeer`** are the per-(scope, peer) kill switch. It runs the schedule switch's own statement, now generalised as `switchSubjectGrants`. OFF tombstones the peer's grants and blocks the provisioning seat, so the next call is refused and nothing a re-provision does brings the grants back.

  These are REQUIRED members of `ScopeHost` and `HostAdmin`, so every implementation in or out of tree needs them. The shared rules are exported from `peer.ts`.

  **Both adapters enforce all of it.** On the Durable-Object path, the coordinator threads the caller to the ScopeDO, which admits it in its queue on every invoke and acknowledges it. The coordinator refuses a success the DO did not acknowledge, the capability session's skew pattern.

  **What "enforced" does and does not mean on Cloudflare.** A deployment ENFORCES a peer call the platform forwards to it: the door, the declared grants, the allowlist and the switch all run there, on real Durable-Object SQLite. A hosted deployment cannot yet ORIGINATE one, because nothing on the hosted path says who is calling until the router hop lands in the next release. Locally, the broker below stands two verticals side by side today.

  **`@substrat-run/vertical-host`** adds `/internal/vertical-invoke`, which takes a strict body naming the caller and nothing that could act as a person, and `/internal/peer-switch`. Both sit behind the platform secret, like every `/internal` verb. They use two OPTIONAL `VerticalScopeHost` methods, and a deployment built before them answers 501.

  **`@substrat-run/adapter-sqlite/vertical-broker`** is the pure host's stand-in for the platform hop. It lets two verticals run side by side locally under the same model. It is a node-only subpath (the `workerd`/`worker`/`browser` conditions resolve to nothing).

  **`@substrat-run/boundary-lint` R9** refuses importing that subpath anywhere but a test, `server.ts` or `seed.ts`.

  **`@substrat-run/contract-tests`** adds `peerContractSuite`, `verticalResolutionContractSuite` and the `peerMod` fixture.

  **The console's denial log and the dashboard's history strip** name a peer as the app it is.

  Not in this release: the hosted transport (the router hop that identifies the calling deployment, and the caller's `calls` declaration), the dashboard controls for the switch, and a binding for a tenant that runs two instances of one vertical.

- 8009cd1: A deployed vertical can now call another vertical of the same tenant. The platform says which app is calling, so the caller holds no credential (#1706, part 2: the hosted transport). Part 1 built the door; this is the path to it.

  **What a vertical author writes.** The caller declares who it calls, in package.json:

  ```json
  { "substrat": { "calls": ["acme/crm"] } }
  ```

  and calls it from its harness:

  ```ts
  const result = await peerClient("acme/crm").invoke("customer/list", {
    limit: 50,
  });
  ```

  There is no address, no token and no outbound-allowlist entry. What the caller may then DO is the target's own `peers` declaration, which its permission diff reviews.

  **How the platform knows who is calling.** The call goes to one reserved address, `peer.substrat.internal`, which is in no DNS zone:

  - the **egress worker** — which every dispatched `fetch` passes through — recognises that address before its outbound policy and hands the call to the router, with the caller taken from the dispatch parameters the router set when it dispatched the caller. Nothing in the request contributes to it, and the body is strict, so it cannot carry one;
  - the **router**'s `PeerCalls` entrypoint (reachable only through a service binding, never over its public `fetch`) resolves the target in the caller's own tenant and dispatches the target's `/internal/vertical-invoke`;
  - a call made where egress cannot see it — from inside a Durable Object, which outbound workers do not intercept — **fails to resolve** instead of leaving the isolate. That is why the address is unroutable rather than real.

  **Module code reaches a peer asynchronously.** An operation, a consumer or a schedule runs inside the scope's Durable Object, where module code has no network by rule. It enqueues a `peer-invoke` platform intent instead (`ctx.requestPlatform`), and the control plane's drain delivers it with the caller taken from the scope it found the row in. At-least-once, with the intent id as the idempotency key.

  **The gates, on both legs:**

  - the caller's declared `substrat.calls` (a version pushed before the declaration carries `null` and is unenforced, exactly as a pre-#303 `outbound` is);
  - the caller is a live, primary instance of the vertical it claims — never a preview, and the refusal names the local broker as the way to test the edge;
  - the target resolves to exactly one primary, active instance **in the caller's tenant**, never guessed when a tenant runs two;
  - a synchronous chain is bounded by `PEER_CALL_DEPTH_MAX`, its own constant, deliberately not shared with #1705's event hop cap.

  **Contract additions.** `@substrat-run/contracts` adds `peer-transport.ts` (`PEER_CALL_HOST`, `PEER_CALL_URL`, `isPeerCallHost`, `PEER_CALL_DEPTH_MAX`, `peerCallRequest`, `peerCaller`, `callsDeclares` and the refusal messages) and the `peer-invoke` intent kind with its payload. The deploy manifest, `RouteTarget` and the version record each gain `calls` beside `outbound`, lifted from the stored manifest by `callsOfManifestJson`. `@substrat-run/vertical-host` exports `peerClient`; `@substrat-run/control-plane-api` adds `VerticalClient.verticalInvoke` and `peerInvokeHandler`; the Cloudflare adapter adds `createPeerCallResolver` and the directory's `peerCallTarget` read.

  **Operators:** the egress worker needs its new `PEER_CALLS` binding to the router's `PeerCalls` entrypoint, and the router now deploys from `src/index.ts` (which exports both the fetch handler and that entrypoint). Without the binding, peer calls are refused — never passed through.

  The console scope page and dashboard app page now show incoming peer access and offer cut-off/restore controls with an audited reason. Hosted switch/status calls delegate to the deployment holding the grants. The dashboard also discloses outgoing targets after installation, keeping missing targets, refused access and unreadable status distinct. `peersDeclaredBy` derives peer permissions from the model's operations. The architecture guide includes an executable local call/cut-off/restore example and operator rollout steps.

  Instance binding when a tenant runs multiple active targets remains excluded, tracked in #1720; ambiguous calls are refused.

- b080e0f: A per-PR preview of an app that signs in at one of the team's auth servers now has a login
  (#1704). A fork copies the app's data and none of its delivered config, and every push binds a
  new version whose config store starts empty. The app's `substrat:auth` holds a client secret
  the platform never stores or reads back, so it can't be copied. Instead, each `preview create`
  (and each push to the preview) gives the preview **a client of its own** at that auth server
  and delivers it as the preview's `substrat:auth`, along with the shared-issuer marker. The
  app's own client is never changed and never learns a preview's callback. Reaping the preview,
  by `preview delete`, `--refresh` or TTL expiry, deletes its client.

  `@substrat-run/contracts` adds the protocol between the control plane and the auth server
  (`preview-client.ts`): three platform-gated routes, `POST /internal/preview-client/check`,
  `POST /internal/preview-client` and `DELETE /internal/preview-client`, with their request and
  response schemas. Every redirect URI on that wire must be `https:`: loopback is refused, since
  both ends are hosted and previews don't exist in local dev. It also adds `oidcCallbackUrl` / `OIDC_CALLBACK_PATH`, and `previewAuth`, the
  `auth` field of `preview create`'s answer.

  `@substrat-run/control-plane-api` adds `VerticalClient.checkPreviewClient` /
  `mintPreviewClient` / `retirePreviewClients`. A deployment that predates the routes (a 404, the
  auth server's JSON 501 fallback, or an SPA shell) reads as "redeploy the auth server", never as
  "the app does not sign in there". It also adds `wirePreviewAuth`, `retireAllPreviewClients` and
  `retireClientsOfReapedScope`. The previews routes answer `auth` and `notes` on create, and
  `callbackUrl` on every listed row.

  `@substrat-run/demo-auth-server` implements the three routes. An install claims an app only on
  a binding **the platform** wrote there (a #1670 places row or a #1619 resource row), together
  with a live client redirecting to the app's callback. Open DCR can forge a callback match on
  its own, so a match alone is not enough. The route refuses a call for any tenant but its own.
  The client is registered through the plugin's own dynamic registration and recorded in a new
  `preview_client` table. Deletes select from that table only, so no delete can reach a client
  it did not mint for that preview.

  `@substrat-run/cli`'s `preview create` prints what happened to the login. For an app on an
  external issuer it prints the preview's callback, and it says that no login config was
  delivered. It also says that per-install Env settings are not carried over.

### Patch Changes

- Updated dependencies [bc6a6bb]
- Updated dependencies [bb10d6d]
- Updated dependencies [84b5fe2]
- Updated dependencies [929ec09]
- Updated dependencies [a9cfc4a]
- Updated dependencies [2c65b67]
- Updated dependencies [8009cd1]
- Updated dependencies [b080e0f]
- Updated dependencies [e7113ea]
  - @substrat-run/kernel@0.119.0
  - @substrat-run/contracts@0.119.0

## 0.118.0

### Minor Changes

- 56a931b: A subject erasure now reaches two more places a copy of the person could survive.

  A redacted platform intent's `result` is redacted too. It is whatever the drain's handler
  returned, and for a connector that is the provider's answer about delivering this person's
  data, so it could quote them. A non-NULL `result` now becomes the same tombstone as the
  payload, and a NULL one stays NULL. `last_failure` is nulled beside it: it attributes
  `last_error`, and once `last_error` is the redaction note, a kept `origin: 'provider'` would
  caption the platform's note as the provider's words.

  The resumable run tables, `_substrat_job_runs` and `_substrat_job_steps`, are reached for
  the first time. A run carries no subject column, so the erasure uses the link it already
  uses for intents: a copy of an event classified as the subject's, at any depth, in the
  run's payload, its cursor or a step's stored result. Each such column is replaced by the
  tombstone and the row's `last_error` by a note. A run still in progress is settled
  `failed`, so no pass is handed a tombstone as a step's answer. A pass that was mid-flight
  when the erasure landed can no longer write its cursor, its status or a fresh step result
  back over the redaction, because both writes are now a compare-and-set on the run still
  being `running`. What this does not reach is external output that names the person with
  no classified event around it. That is stated as a limit in the kernel design, and
  declaring a subject on a run is the open design that would close it.

  A failed delivery of one of the subject's redacted events has its error text replaced by a
  note, because a consumer's or executor's throw can quote the payload it failed on. A
  delivered row is left alone, since an error there would mark it dead-lettered.

  `SubjectShredReceipt` gains `jobRunsRedacted`, counted once per run however many of its
  columns and steps were rewritten, and defaulted so an older receipt still parses. On the
  hosted adapter, an erasure against a scope whose host predates this change is refused
  with a `503` before the subject key is touched, as it already was for a host that
  predates the intent redaction, so it can be re-run after a redeploy.

### Patch Changes

- Updated dependencies [030fafd]
- Updated dependencies [56a931b]
- Updated dependencies [429cc84]
  - @substrat-run/contracts@0.118.0
  - @substrat-run/kernel@0.118.0

## 0.117.0

### Minor Changes

- 6504a99: A vertical can now share by link, and the permission checker enforces the link. A capability is authority carried by a secret rather than held by a principal: "anyone with this link may read this folder until Friday". An operation mints one with `ctx.capabilities.mint({ entity, permissions, operations?, expiresAt?, maxUses? })` and gets the secret back once. Whoever exchanges that secret acts as `{ capability: <id> }`, which is a new member of the event and denial actor union.

  - **Exactly one subtree, exactly its keys.** A capability reaches its entity and everything beneath it through declared parent edges, and only the keys it carries. It holds no node-level authority, so an operation whose only check is a node-level one refuses it. An optional `operations` list narrows it further, and is enforced before the handler runs.
  - **Never more than its minter holds, on every use.** Each key is checked on the entity at mint time with the operation's own check, the same way `ctx.grant` checks. The checker also re-checks the minter every time the capability acts, so a link stops granting the moment its minter loses access. Only a principal may mint. A capability, a connection, a schedule or a consumer cannot.
  - **Directory-backed.** The capability is a row in the scope's own spine (`_substrat_capabilities`), read on every check. A revoke takes effect on the next call, including through sessions already handed out. `ctx.capabilities.revoke` is open to anyone who could have minted the capability, and `ctx.capabilities.list` reads them back.
  - **A use is an exchange, not an invocation.** `ScopeHost.exchangeCapability` trades the secret for a session token and counts one use. `maxUses` bounds how many browsers may hold a capability, not how many reads they make. A single-use capability exchanged twice at once admits one. `getCapabilityScope(sessionToken, …)` is the door, and it re-resolves the session on every invoke.
  - **On the spine.** Events a capability causes carry `{ capability }` as their actor, with K-34 authorization naming the root it was granted on. Its refusals land in the K-35 denial log. Every exchange is a `capability.exercised` spine event. A MODULE's mint and revoke (`ctx.capabilities`) are spine events too (`capability.minted`, `capability.revoked`), but the platform's `HostAdmin.mintCapability` and `HostAdmin.revokeCapability` write the admin log only. A consumer must not wait for a `capability.minted` or `capability.revoked` that a platform mint or revoke never produces.
  - **Only the secret's hash is stored.** The kernel keeps its SHA-256, and an idempotent replay of a mint returns `[capability secret withheld]`. There is also a tripwire for accidents: while the minting invocation runs, `ctx.emit`, `ctx.requestPlatform` and `ctx.sql` refuse any record that carries the secret verbatim, anywhere in it (keys, entity ids, request kinds and byte parameters included). It catches a module persisting its own secret by mistake. It is not a boundary against a module that means to leak one, which could encode it first.
  - **`@substrat-run/vertical-host`: `mountCapabilityExchange`.** The link carries the secret in its fragment (`#share=…`), which never reaches a server. The page posts it once to `/api/capability/exchange`, and the response sets the session as an HttpOnly `sb_capability` cookie, with `no-store` and `Referrer-Policy: no-referrer`. `capabilityStubOf(c, host, node)` then gives a request's stub.
  - **`become` capabilities, platform-minted.** `HostAdmin.mintCapability` mints a capability whose exchange yields a principal, the shape an owner claim link or an invite has. It requires an expiry and a use limit, and is audited. `HostAdmin.revokeCapability` revokes any capability. An exchange can name the one mode it takes, and a secret of the other mode is refused without spending its use.
  - The dashboard's history and the console's denial log name a capability actor as the link it came through.

- aabc227: A permission key is at most 41 characters now, and `ctx.check` refuses one that is not a key.

  **Breaking, for a key of 42 characters or more.** `permissionKey` gains `.max(41)`, exported as
  `PERMISSION_KEY_MAX_LENGTH`. A manifest, role or grant naming a longer key is refused when it is
  parsed, including at push. It is not an arbitrary number: the checker finds a principal's grants
  with `relation LIKE 'granted:<key>%'`, and a Durable Object's SQLite refuses a LIKE pattern over
  50 bytes. A 42-character key parsed, deployed, and then made every check of it throw on a hosted
  scope while passing every local test. The longest key declared anywhere in this repository is 29
  characters.

  **`ctx.check` parses the key it is handed.** The `PermissionKey` type is compile-time only, so a
  module that cast a string past it (`'Workorder:Read' as PermissionKey`) used to be refused as a
  denial and recorded in the denial log under a key that cannot exist. Under a system actor (a
  consumer), whose check is allowed without asking the checker, the same key was allowed, and
  `ctx.grant` wrote it into the tuple store. Both adapters now parse the key first, above the
  system-actor shortcut. A malformed key throws an `internal` error that names it. That error is not
  a denial, so no denial row is written. `ctx.grant` and `ctx.revoke` inherit the check, because they
  re-check before writing.

  It fails closed. A throw hands back no decision, so nothing can pass `assertAllowed`, and nothing is
  added to the `authorization` the operation's events carry. A caller that catches the throw and
  carries on has skipped a check. It has not been granted one.

  The new `assertPermissionKey` in `@substrat-run/kernel` is the one parse both adapters call.

- df5bf46: A directory that is upgraded in place can no longer be left half-upgraded, so an interrupted upgrade cannot lose identity links or the admin log.

  Two of the directory's tables change shape on an older store: the external-identity links (their key becomes per-tenant) and the admin log (a platform-level entry may name no tenant). SQLite cannot alter either in place, so each is rebuilt — a new table is filled from the old one, the old one is removed, the new one takes its name — and those steps used to be committed one at a time, on both the self-hosted directory and the hosted one. A stop between removing the old table and renaming the new one left the rows in the scratch table with nothing named after them. The next start then created an empty table of the correct new shape, took it for an upgrade already done, and never looked again: every external identity stopped resolving to a principal, or the audit trail came back empty, and nothing reported an error.

  Each rebuild is now a single transaction, so it either finishes or leaves the table exactly as it was — no in-between state exists to be recovered from. A scratch table carried in from underneath, such as a restored backup taken mid-upgrade, is cleared before the copy rather than stopping the directory from opening.

  Nothing to change to adopt it. A directory already in the new shape is untouched.

- 44299a1: A subject erasure now reaches the spine's second copy of an event. `shredSubject`
  redacted `_substrat_outbox` and nothing else, but a host with no control plane cannot
  run a connector, so each connector delivery becomes a `connector:<provider>` platform
  intent whose payload is the whole event — and nothing ever deletes those rows. A name
  therefore survived the erasure in the live scope database, and in every export, backup
  and PITR window taken from it afterwards. Both tables are redacted now, in one pass.

  The intent's `payload` column is `NOT NULL`, so it is replaced by an obviously-redacted
  tombstone rather than nulled; `last_error` goes with it, being free text a provider
  wrote about this person; and a still-pending intent is settled `failed` in the same
  statement, so nothing is ever handed a tombstone to drain. The row itself stays, so the
  journal still shows that something was asked of the platform, by whom, and when. Which
  intents are selected is the outbox's own predicate — the subject, and a `piiClass` other
  than `none` — read off whatever event the payload embeds, so a copy is never judged more
  harshly than the original. `SubjectShredReceipt` gains `intentsRedacted` beside
  `eventsRedacted`, defaulted so an older receipt still parses.

  Settling a platform intent is now a compare-and-set on `status = 'pending'`. The drain
  reads pending rows, runs a handler, then settles, so a settle can land after an erasure
  has redacted the row — and settling by `id` alone wrote a provider's reply, which can
  quote the person, back into `last_error` on a row whose payload had just been emptied.
  Nothing legitimate is refused: the drain only ever reads pending rows, so every settle
  targets one that was pending when it was read. A settle that finds the row already
  terminal now does nothing.

  On the hosted adapter, an erasure against a scope still running a scope host from before
  this change is **refused** rather than half-performed. That host's redaction never reaches
  the intent journal, so going ahead would destroy the subject's key — the irreversible half
  — while leaving their payloads in place. The refusal is a `503` naming the scope, and the
  erasure can simply be re-run once the vertical is redeployed.

- 105a4c3: A scope's schedules now have an off switch that holds. `HostAdmin.revokeFromSystem` turns
  one module's scheduled work off on one scope, and `restoreToSystem` turns it back on. Both
  take a required `reason`. Each call writes two admin-log rows, its intent first and then
  its outcome, paired by the `operationId` the call answers with. A repeat call is logged
  too. Staff reach them over HTTP as `DELETE` and `POST` on
  `/tenants/:tenantId/scopes/:scopeId/system-grants`, with the body `{ moduleId, reason }`.

  - **Module-wide, on one scope.** Schedules share permissions, so switching off one schedule
    or one permission would either switch off its siblings too or make it fail on every pass.
  - **Nothing fires while it is off.** `runDueSchedules` reports each schedule as `skipped`,
    with `switchedOff: true` on the report. It is never `failed`, and the cadence clock is left
    alone, so a due schedule fires on the first pass after the restore.
  - **It is a kill switch, not a pause.** The module's `system:` grants on the scope are
    revoked too, so a job run acting with that authority is denied by its own check.
  - **Restore is the lever; a grant is not.** The off position is its own marker tuple. While
    it is off, `grantToSystem` for the module on that scope is refused (409 `conflict`), and a
    reconcile seats none of the module's system grants, not even one a newer version declares.
    A restore gives back exactly what the switch took. A grant revoked separately before the
    switch was pulled stays revoked.
  - **Provisioning's seat is now `seatScopeTuple`**, which replaces the `SEAT_SCOPE_TUPLE_SQL`
    constant (unreleased) because it binds the subject twice.
  - **Hosted scopes.** The switch is moved in the vertical's own deployment, over the new
    platform-secret `/internal/system-switch` route. A deployment built before that route
    answers with a 501 that says to redeploy, and nothing is switched. A transport failure or a
    5xx from the vertical is reported as a failure, because the switch may have moved.

- a8c2c64: A tenant's storage can be read on demand: the size of each of its scope databases, and their sum.

  `GET /meters/storage?tenantId=…` (staff-only) answers one page of the tenant's scopes, each
  with its database size in bytes: `SqlStorage.databaseSize` on Cloudflare and
  `page_count × page_size` on SQLite. A scope is read through `HostAdmin.scopeDatabaseSize` when it is co-located, and
  through the vertical's new `/internal/database-size` when a vertical's deployment holds it.
  The console's tenant page has a **Storage** card that reads only when the button is pressed.

  Nothing is stored and nothing sweeps. Reading a scope's size wakes its Durable Object, so a
  reading is bounded to one page of at most 200 scopes (default 50) with at most 8 reads in
  flight, and there is no fleet-wide form. A scope whose read fails is listed with its error and left out
  of the sum, and the reading says `complete: false`. Only a reading that covered every scope
  with no failure is complete. Attachment files, per-tenant D1 databases and the lake are
  not counted, and each reading names them in `excluded`.

  `HostAdmin.scopeDatabaseSize` is a new required method on the kernel's host-admin interface.
  `VerticalScopeHost.databaseSizeLocal` is optional, so a vertical built before it still
  satisfies the interface, and its route answers 501 rather than a size.

- 02c181a: The recorded sweep history no longer drops one of two entries when a recurring schedule and a freshness expectation in the same app happen to share a name.

  An app's sweep reports its outcomes in batches, one batch per pass, and each entry is filed under the thing it is about: a schedule under its operation name, a freshness expectation under its event type. Nothing keeps those two sets of names apart — `orders.placed` is an ordinary name for either — and duplicate protection judged an entry by its batch and that name alone, without asking which kind it was. So when a schedule and a freshness expectation in one app shared a name, whichever of the two arrived second in a batch was discarded as a duplicate, with no error. The history then showed a gap, and a gap is exactly what a stopped freshness check or a missed schedule run looks like there.

  Duplicate protection now takes the kind into account, so the two entries are kept side by side. A batch delivered twice is still recorded once.

  Existing platform stores are updated the next time they start, on both the self-hosted and the hosted store: the duplicate check is replaced, and every entry already recorded is kept exactly as it was. Nothing to change to adopt it.

### Patch Changes

- 269fa7a: A reconcile no longer undoes a revoke. Re-running provisioning creates the grants it finds
  missing and leaves a revoked one revoked.

  Provisioning re-runs often. A private vertical's push, the console's **Re-run provisioning**,
  a tenant's Update and, since the last release, every listed promote each reconcile the
  installs. Each reconcile re-wrote the tuples provisioning grants with
  `INSERT OR REPLACE … revoked_at = NULL`. That created a missing grant, but it also brought
  back a revoked one. So a revoke of the owner's seat, of a connection grant, or of a module's
  `system:<module>` schedule grant (the per-scope switch that turns its schedules off) lasted
  only until the next reconcile, and nothing said so.

  Provisioning now **seats** a tuple instead, with the kernel's new `seatScopeTuple`. Both
  adapters use it: `provisionScopeLocal` on Cloudflare, and `provisionScope` on both.

  - **Missing** → created, live. A scope whose storage was recreated is still repaired (#332).
  - **Live** → its expiry follows the platform's, as before.
  - **Revoked** → left exactly as it is, including `revoked_at` and `expires_at`.

  **One exception, for the owner's seat.** If leaving the owner-of-record revoked would leave
  the scope with no effective role grant at all, a reconcile re-seats the owner. A scope nobody
  can act in is the lockout a reconcile exists to repair. So revoke the owner **after** seating a
  successor, and the revoke holds. "Effective" means what the permission check means: someone
  holding a role the vertical still defines. A grant of a role a later version removed passes no
  check, so it does not count as a holder, and it no longer keeps a scope from being repaired.
  The guard that decides whether a scope enforces its permissions locally reads the same rule.
  Two consequences of the owner exception:

  - Revoking the last role holder is undone at the next reconcile.
  - The owner it re-seats is the one `owner_of_record` names, and the first owner written there
    stays. If a successor is later revoked too, the original owner comes back.

  To lock out a compromised owner, suspend the scope. A seat revoke is not that lever.

  An explicit grant still clears a revoke: `assignScopeRole`, `grantEntityLocal`,
  `connectorGrantLocal`, and `HostAdmin`'s `assignRole`, `grant`, `grantToSystem`,
  `grantToConnection` and `grantToOrg`. Granting someone again gives them access again.

- 1df078d: A restore on the hosted store rebuilds the tables the dump did not carry

  A restore replays only what its dump holds and then re-asserts the kernel spine, so a
  module's own tables are dropped and not rebuilt by the restore itself — a dump captured
  from a world that keeps part of the spine elsewhere, or a targeted repair supplying only
  the tables being fixed, legitimately carries fewer tables than the scope has. Both stores
  lean on the next migration pass to recreate them, and only one of them actually ran it.

  The self-hosted store re-reads which migrations have been applied on every pass, so it
  re-applied and the tables came back. The hosted store memoises the pass per live instance,
  and nothing on the restore path cleared that memo: a scope still in memory went on
  answering "migrations are done" over tables that had just been dropped. The next operation
  touching one failed with a bare `no such table`, and kept failing until the scope was
  evicted or a sweep forced a fresh attempt — neither of which a restore triggers, and
  neither of which an operator would think to do, because the restore reported success.

  A restore now forgets the memoised pass, exactly as the sweep's retry does, so the next
  call re-runs it and rebuilds whatever the dump omitted. A dump that did carry its tables
  re-applies nothing: the migration journal it brought is what the pass reads, and an
  already-journaled version is skipped.

  Nothing about what a restore writes changes — the same dump lands the same way — and
  the self-hosted store is untouched, having never had this problem. The shared suite both
  stores must pass now pins the agreement: restore a dump that omits a module's tables, and
  the module works afterwards.

- 2fa5147: One malformed platform-intent row no longer makes a scope's whole intent list unreadable.

  Every read of a scope's intent journal returns a list — the drain's pending queue, the
  journal history, and `ctx.platformRequests` inside an operation — and the row decode behind
  all three was strict. A single row whose JSON would not parse therefore threw for the whole
  scope: the drain could not read its own queue, and the history read, which exists so a
  failed intent explains itself afterwards, was switched off by exactly the row that failed.
  Module code cannot write such a row, but a restore replays a dump's rows verbatim, so a dump
  from another world or one edited by hand was enough.

  The reads are tolerant now, and say so. A row that does not decode is returned beside all
  the others with a new optional `decodeError` naming every column that failed, and each of
  those fields comes back empty — `null`, or a self-naming marker for the requester — rather
  than guessed at. Every value a read returns still satisfies the published `PlatformRequest`
  schema: a row whose id, kind, status, attempt count or request time is itself corrupt has no
  honest empty value to fall back to, and is still refused as it was. A row the platform wrote
  carries no `decodeError` at all, so a healthy list reads exactly as it did before. The three
  copies of the decoder are now one, in the kernel (`platformRequestOf`).

  The drain stays strict where it acts. A row carrying `decodeError` never reaches a handler:
  it is settled `failed`, attributed to the platform, with the decode failure in its
  `lastError`, and lands as a terminal ops failure like any other refusal.

- 1f223f5: One malformed event or denial row no longer hides a whole list, or stops the work queued behind it.

  A row whose JSON would not parse used to throw out of every list it appeared in. That covered an
  entity's history and timeline, the walks that explain why something happened, the denial log and
  its summary. Worse, it covered the event deliveries themselves, where one bad event halted every
  event of its type behind it on every pass. Module code cannot write such a row, but a restore
  replays a dump's rows verbatim, so a dump from another world or one edited by hand was enough.

  **The reads return it, and say so.** A history, timeline, cause-walk, invocation, denial-log or
  denial-summary row that does not decode now comes back beside all the others. It carries a new
  optional `decodeError` naming every column that failed, and those fields come back empty: the
  actor as `{ system: 'undecodable' }`, a JSON field as `null`. That is what tells an unreadable
  payload from an erased one. Every value still satisfies the published schema. A row whose own id,
  type or time is corrupt has no honest empty value and is still refused, as before.

  A denial whose permission key is malformed is listed, not refused. That row can come from a
  module that cast a bad key into a permission check, not only from a dump, and the log is where
  you go to find out why. Its permission reads as `undecodable:permission`, and `decodeError` quotes
  the key it actually checked. A healthy row carries no `decodeError` at all, so a clean list reads
  exactly as it did.

  **The work skips it, and keeps going.** An event that does not decode is dead-lettered for each
  consumer and executor it was due for, with the columns that failed as the error. Its handlers are
  never called with it, and the events behind it are delivered. An executor gives up on such an event
  on the first attempt, since decoding the same stored text again cannot succeed. The Tier-2 drain
  steps over the row too. It is never shipped in a guessed-at form, because the lake cannot take a
  row back, and it is never stamped as drained, because it never left. The events behind it still
  ship. The sweep reports the skipped event ids on every pass, and `readHistory` still returns the
  event with its `decodeError`. That event is missing from the lake until the row is repaired.

  The platform also checks every event against the published schema itself, just before it
  ships to the lake. An app deployed on an older version sends its events unchecked, so this is
  what keeps a malformed one out of the lake whichever version the app runs. An event that fails
  is treated exactly like a skipped row: not shipped, not stamped, and counted in the report.

- Updated dependencies [6504a99]
- Updated dependencies [aabc227]
- Updated dependencies [fb37a3e]
- Updated dependencies [44299a1]
- Updated dependencies [4ef164c]
- Updated dependencies [d7eb089]
- Updated dependencies [269fa7a]
- Updated dependencies [105a4c3]
- Updated dependencies [a8c2c64]
- Updated dependencies [02c181a]
- Updated dependencies [2fa5147]
- Updated dependencies [1f223f5]
  - @substrat-run/contracts@0.117.0
  - @substrat-run/kernel@0.117.0

## 0.116.0

### Minor Changes

- e22db55: A delivery now records which request attempted it, so a retry can be told apart from the call that first produced the work.

  Events already carried the identifier of the request that produced them, and a delivery could be traced back to its event. What that gave was the call that _emitted_ the work, never the call that _attempted to deliver_ it — and for anything with retries those are routinely different. The first attempt happens while the original request is still finishing; every attempt after it happens on a background sweep minutes or hours later. So a delivery that eventually gave up appeared to belong to the request that started it, and the work that actually failed was filed under a call that had long since returned successfully.

  The identifier now goes onto the delivery as each attempt is written, on both the self-hosted and the hosted store, and it moves with the row — a record always describes its most recent attempt, the way the attempt count and the timestamp already do. Nothing is invented where none was supplied: a background sweep, a scheduled run or a seeding script records none, which reads as unrecorded rather than as an attempt that belonged to nowhere. Deliveries already recorded keep that unrecorded value; nothing can decide afterwards which attempt produced them.

  Both places a delivery is read carry the new field — the view of what one event set off, and the list of deliveries that gave up. The second of those already showed a request identifier, which was the emitting call; it now shows both, and describes each for what it is.

  No application code changes to adopt it. It does take a redeploy: the identifier is minted by platform code an app bundles into its own deployment, so an app already running keeps recording nothing until it is rebuilt on this version and pushed.

- a67c59b: A refused permission check now records which request it happened during, so a denial can be looked at beside everything else that call did.

  Events already carried the identifier of the request that produced them. A denial carried none — and a denial produces no event, which is the whole point of it, so it was the one thing a request could do that nothing could tie back to the request. The record named the operation that was attempted, never which attempt, so two refusals a second apart were indistinguishable and "what else was this call doing" stopped at the parts that succeeded.

  The identifier now goes onto the denial the same way it goes onto an event: minted by the platform per request and stamped on the refusal as it is written, on both the self-hosted and the hosted store. Nothing is invented where none was supplied — a seeding script, an internal call or an attachment request records none, which reads as unrecorded rather than as a refusal that belonged to nowhere. Refusals already recorded keep that unrecorded value; nothing can decide afterwards which call they came from.

  The denial read surfaces carry the new field, so anything already reading a scope's refusals sees it without changing how it asks.

  No application code changes to adopt it. It does take a redeploy: the identifier is minted by platform code an app bundles into its own deployment, so an app already running keeps recording nothing until it is rebuilt on this version and pushed.

- 45d2f15: An app's screens can now be told when something changed, instead of asking every few seconds.

  Every screen that watches for change has had to poll, because nothing on the platform could hold a connection open and push. An app's scope keeps the one truthful record of what happened — every change it makes is written there — and it can now also hand out a subscription to it: a connection stays open, and when a change commits, whoever is watching is told.

  What is sent is a notice, not the row. A frame names what changed — the kind of thing, which one, and when — and the screen re-reads it through the same operation it already calls. So nothing arrives that has not been through the app's own declared read, with that read's permission check and its own handling of personal data, and a subscription can never become a second way to get at data that the ordinary way would have refused.

  Who is told what is decided per change, per watcher, after the change has committed. An app says which kinds of thing are watchable and which permission it takes to read one, and a change is announced only to watchers who pass that permission **on that particular record** — the same walk a read of it would make, so a record shared with one person and not another is announced the same way. A kind of thing the app has not declared watchable is announced to nobody, which is also what an app that says nothing gets: silence, exactly as before. Permission is re-checked on every frame rather than once when the connection opens, so access taken away while somebody is watching stops the notices with it.

  A watcher costs nothing while it is idle — a scope with connections open still sleeps between them — and a change that cannot be announced never affects the change itself: it has already been saved, and the screen's existing periodic refresh remains the floor underneath the notices.

  Not every connection can carry one. Where an app is reached through a customer's own domain that is itself proxied, the network in front of us does not carry these connections at all, so the platform declines the subscription rather than opening one that would never deliver — and says so in the reply, so the screen knows it is falling back to asking rather than being told. That is decided per request, from what the connection itself reports, so it follows the customer's own DNS the moment they change it.

  Self-hosted apps are unaffected and unchanged: the self-hosted store runs inside the calling process, with nothing that outlives a request to hold a connection open, so it does not offer subscriptions — and asking it for one is refused when the app is compiled, rather than hanging at runtime.

  Nothing changes for an app that says nothing: no app is watched until it declares which of its records are watchable, and one that declares none behaves exactly as it did. Taking it up is not automatic either — an app says what is watchable, opens the door on a screen, and has that screen listen — and the last two of those are not in this release. What ships here is the platform side: the subscription, the filter, and the declaration they read.

- e99332e: `redrainEvents` can now answer how many rows a window holds without reopening any of them: `countOnly: true` on its input, absent everywhere else, so the verb behaves exactly as before for every caller that does not ask. The count is UNBOUNDED where the reopen is batched at `REDRAIN_BATCH` — an aggregate materialises no rows, so it answers for the whole window in one call rather than the first batch of it.

  A count leaves an **access-log** row, because it is a `HostAdmin` read and K-24 takes all reads rather than a chosen subset — the window it named and the number it found, so "who counted this tenant's outbox" has an answer. What it writes no row in is the **admin** log: those two receipts exist because a reopen is a second egress of a tenant's payloads, and a row claiming a redrain on a scope that was only counted would be a false statement in the log that is the evidence.

  The transport keeps the two apart by PATH rather than by a flag, at both hops where the peer is deployed on its own clock: `POST /tenants/:tenantId/scopes/:scopeId/redrain-count` on the control plane and `POST /internal/redrain-count` on a vertical. A `countOnly` field on the existing routes would be stripped by an older deployment's Zod boundary, which would then reopen the window and answer with a number shaped exactly like the count that was asked for. A path it does not serve refuses instead, with the rows untouched.

  `pnpm lake:redrain --drained-before=… --dry-run` therefore prints real per-scope totals and a fleet total, in place of the paragraph saying it could not know (#1545).

- 1c55458: Long work can now stop halfway through and carry on from where it stopped, instead of starting again.

  The platform already had three ways to move work off a request, and each one assumes the work finishes. An effect that fails is retried whole. A recurring operation fires and must run to the end. A maintenance pass does its round and reports it. None of them fits an import that walks a hundred thousand records in an external system over an hour, where a deploy, an eviction or a single upstream hiccup means starting from nothing.

  There is now a fourth kind of work for exactly that. A run is a record kept with the app's own data: what it was asked to do, where it has got to, what it has counted, when it started, and — if it stopped — why. Work inside a run is done in named steps, and a step that has already succeeded is not done a second time, whether the interruption was a failure further along or the machine disappearing mid-way. Between stretches of work the run hands forward a marker of where it reached, so the next stretch resumes there rather than at the beginning.

  Asking for a run that is already in flight joins the one already happening and gives back its identity, rather than starting a rival walk over the same source. That is a decision the driver makes rather than a constraint on the record, deliberately: a run whose worker vanished is still an unfinished run and has to be restartable, which a "only ever one of these" rule would refuse.

  What may be handed to a run is ids and configuration — the things that survive being passed between machines. Bytes, dates, class instances and functions are refused when the run is started, naming the exact field, the same way an invalid request to an app is refused. A step that runs out of retries ends its own run with the error kept on the record, and never disturbs the other runs beside it.

  Both the self-hosted and the hosted store keep the same records and behave identically; the behaviour is pinned by one shared conformance suite that runs against each.

  No application code changes to adopt it, and nothing existing behaves differently. Runs only appear where a deployment registers work of this kind and starts one.

- 0b993ff: The platform sweep's gating state now records which KIND of unit each row is about, so a recurring schedule and a freshness expectation can no longer end up sharing one row.

  The sweep keeps two kinds of bookkeeping per app: when each recurring operation last ran, and when each freshness expectation's verdict was last recorded. Both lived in one table, told apart only by the spelling of their key — a freshness row's key began with `freshness:`. Nothing enforced the other half of that: an operation name is any non-empty string, so an app declaring a schedule literally named `freshness:orders.placed` wrote into the row the freshness evaluator was using for `orders.placed`. The two then overwrote each other every pass — the schedule read the evaluator's last verdict as its own last run and skipped when it was due, and the freshness view reported a verdict that came from a schedule.

  The row now says which it is, in a column, using the same two words — `schedule` and `freshness` — that the recorded sweep history already uses. Both are part of the key, so the two families cannot meet however they are named, and the writer states which kind it is writing rather than the reader guessing from the key.

  Rows already recorded are migrated in place on the store's next wake, on both the self-hosted and the hosted store: each keeps its key and its recorded time and verdict exactly, and is filed under the kind its key already implied. Nothing is re-run and nothing is re-judged by the migration — a schedule does not fire early because of it, and a freshness verdict is not recomputed.

  No application code changes to adopt it. The gating state is platform-owned and nothing user-facing reads it directly.

### Patch Changes

- 70c1dc7: `admitVersion`'s refusal of a rejected version — `version … was rejected — publish a new one` — is thrown as `substratError('conflict', …)` rather than a bare `Error` (#113 phase 5). The sentence is byte-identical; what changes is that the refusal now carries its own code, so a transport renders the 409 from the declaration instead of a caller recognising the message. It is thrown on the COORDINATOR, not inside a Durable Object, which is what makes this possible today. No interface, migration or permission change.
- 93710da: `deleteVertical`'s two bound-scope refusals are thrown as `substratError('conflict', …)` rather than a bare `Error` (#113 phase 5) — the live one ("delete or rebind them first") and the archived one ("reap or restore them first"). The sentences are byte-identical; what changes is that each refusal now carries its own code, so a transport renders the 409 from the declaration instead of recognising the prose. Both are thrown on the COORDINATOR, which is what makes this possible at all. No interface, migration or permission change.
- b9d6a7b: The five `unknown version …` refusals in the admin surface are thrown as `substratError('not_found', …)` rather than a bare `Error` (#113 phase 5) — `admitVersion`, `rejectVersion`, `promoteVersion`, `bindScopeVersion` and `versionManifest`, each a null check after a registry read. The sentences are byte-identical; what changes is that the refusal now carries its own code, so a transport renders the 404 from the declaration instead of a caller recognising the message. All five are thrown on the COORDINATOR, which is what makes this possible: a throw raised inside a Durable Object arrives with its `name` folded into the message and its code gone, so the families that throw there cannot follow yet. No interface, migration or permission change.
- ebe283f: The nine `unknown vertical '…'` refusals in the admin surface are thrown as `substratError('not_found', …)` rather than a bare `Error` (#113 phase 5). The sentences are byte-identical; what changes is that the refusal now carries its own code, so a transport renders the 404 from the declaration instead of a caller recognising the message. No interface, migration or permission change.
- Updated dependencies [e22db55]
- Updated dependencies [a67c59b]
- Updated dependencies [45d2f15]
- Updated dependencies [e99332e]
- Updated dependencies [1c55458]
- Updated dependencies [0b993ff]
  - @substrat-run/contracts@0.116.0
  - @substrat-run/kernel@0.116.0

## 0.115.0

### Minor Changes

- 1a6fe4d: `HostAdmin.listIdentityMemberships(actor, provider, externalId)`: which tenants a central-pool login is in, with each tenant row, the login's principal in it and the scope the link was made in — one directory read and one access-log row, where composing it from `listIdentityTenants` + `getTenant`/`resolveIdentity` per tenant cost 2N+ reads. Central pools only, as `listIdentityTenants` is.

  `GET /verticals` takes `ownerTenant` and `visibleTo` for a staff/service caller that wants one tenant's slice rather than the registry. Both only narrow, and both are ignored for a builder session, whose view is fixed by its auth.

  Dashboard: every `/api/*` request used to resolve its caller through a chain of directory round trips that grew with the number of teams the login is in — about three seconds for a login in ten. It is now one read, reused for 30 seconds; the idempotent self-heals (pool registration, role reconcile, catalog seed) run once per isolate instead of once per request; the deployment and app routes ask their independent reads together and no longer hydrate every version of every vertical to check that one slug is yours; and metrics reads are remembered for a minute per data centre (logs never are).

### Patch Changes

- Updated dependencies [1a6fe4d]
  - @substrat-run/contracts@0.115.0
  - @substrat-run/kernel@0.115.0

## 0.114.0

### Minor Changes

- f58aa74: An app's **Flow** view now lists **deliveries that gave up**: every event a handler failed on and will not retry, newest first, with the record it was about, the handler that failed, how many times it ran and the error it threw.

  Before, you could only see a failed delivery by opening the event that caused it, so you had to already know which record to look at. A handler inside your app doesn't retry, so a single failure is final, and these are the rows that need someone. Deliveries that are still being retried aren't listed. If the list can't be read, the view says so; it doesn't show an empty list that looks like nothing went wrong.

  For platform code, `readDeadLetters` in the kernel is the read behind it: paged, with no payloads. Both hosts expose it as `deadLetters`. The vertical host serves it on `/internal/dead-letters`, and the control plane serves it on `/tenants/:t/scopes/:s/dead-letters`, where each read leaves an access-log row like the other event reads.

### Patch Changes

- Updated dependencies [f58aa74]
  - @substrat-run/contracts@0.114.0
  - @substrat-run/kernel@0.114.0

## 0.113.0

### Minor Changes

- c146761: Any event in an app's history can now show **the rest of the request it came from**: **Same call** lists everything that request recorded, in order.

  **Why?** and **What did it do?** both follow cause, so neither can show two things one request did side by side — placing an order and reserving its stock, say, when neither caused the other. **Same call** can, and it marks which entries were raised by a handler reacting to another event in the same request.

  It shows only what the request recorded. A read, or a check that changed nothing, leaves no record, so it isn't listed, and the view says so rather than letting a short list pass for a quiet request. A request that recorded more than one read shows says that it did. Events from seeds and internal calls, and events from before requests were recorded, carry no request, and the button says why it is unavailable instead of opening onto nothing.

- c3c92e9: Events now record which request produced them, so everything one call did can be looked at together.

  The record could already say what an event was caused by and which operation raised it. What it could not say was that two events came from the same request — and that is the grouping any trace view is built on. A request that touches four records and sets off three handlers left eleven entries with no way to tell they were one piece of work.

  Each request now carries an identifier that goes onto every event it produces, including those its handlers raise while finishing up, and into the record of the request itself. So an event can be traced to the call that made it, and that call to how long it took and how it ended.

  There was no existing identifier to reuse: the one the platform stamps on logs is added after the fact and is not visible to running code, and it does not survive the hop to an installed app. Nothing is invented where an identifier was not supplied — a seeding script or an internal call records none, which reads as unrecorded rather than as a request that never happened.

  No application code changes to adopt it — an app writes nothing to opt in, and the operations it already has start carrying it. It does take a redeploy, though: the identifier is minted and forwarded by the platform code an app bundles into its own deployment, so an app already running keeps recording nothing until it is rebuilt on this version and pushed.

- 2fc7187: A dropped Tier-2 lake table can now be rebuilt without losing history.

  The drain stamps `drained_at` on every outbox row it ships, and until now the stamp was one-way. That mattered as soon as a lake table had to be dropped: a Pipelines stream cannot change its schema in place and a sink refuses to write to an existing table, so adding a column means a new table. Dropping the old one did not clear the stamps, so every event already shipped became history the drain would never offer again, and the new table started with a silent hole behind it.

  `HostAdmin.redrainEvents(actor, tenantId, scopeId, { drainedBefore })` clears the stamp on rows stamped strictly before an instant, so the ordinary drain ships them again. The instant is required and is the whole safety property: clearing every stamp would also reopen rows already shipped to the rebuilt table and write them there twice. Strictly before, because a row stamped at exactly that instant went to the new table. An instant in the future is refused outright, wherever the call comes from: it would clear the stamps on rows the drain shipped _after_ the rebuild, which is the double-write the required instant exists to prevent.

  It is delegated to the vertical's deployment like the stamp it undoes, and exposed on the control plane as a staff/service-only route. Each call reopens a bounded batch rather than the whole window at once — the outbox is never pruned, so on a long-lived scope "every stamped row before an instant" is unbounded work, and one oversized attempt would fail and keep failing, leaving the scope that most needed reopening unable to finish. The call reports how many rows it reopened, and the caller repeats until that is zero; `pnpm lake:redrain` does this per scope, and the route says whether more remain so a single request is never mistaken for a finished window.

  The audit trail is written in two parts, because the reopen and the record of it are separate writes. An **intent** row goes down before anything is reopened, naming the window: if the process dies in between, the attempt is still on the record — a retry would find the stamps already cleared, reopen nothing, and otherwise have had nothing to report. An **outcome** row follows only when rows actually moved, so re-running over a window already reopened still leaves no receipt claiming work it did not do. A second egress of a tenant's payloads is exactly what the audit log must not lose track of.

  `scripts/lake-redrain.mjs` (`pnpm lake:redrain`) walks every active scope with it and is safe to re-run.

  `scripts/lake-provision.mjs` now authenticates with its own `CF_LAKE_ADMIN_TOKEN` rather than `CF_API_TOKEN`. `CF_API_TOKEN` is pushed to the running control plane as a worker secret, so widening it would hand deletion of the audit lake to anything that compromises the plane. After creating a stream it prints the new id directly and the full rebuild sequence including the re-send, and it no longer prints "has no snapshots — nothing committed" directly below a warning that snapshots are being discarded.

### Patch Changes

- Updated dependencies [c146761]
- Updated dependencies [c3c92e9]
- Updated dependencies [2fc7187]
- Updated dependencies [7e6f925]
  - @substrat-run/contracts@0.113.0
  - @substrat-run/kernel@0.113.0

## 0.112.0

### Minor Changes

- c697b15: The access log now says what was read, on the path every real deployment takes.

  Reading a customer's data through the platform has always been recorded. But the record was only complete when the data happened to sit alongside the control plane — and in production it never does: it lives with the app that owns it. On that path the log held only the fact that a scope had been looked up, with nothing about what was then read. Opening an app's summary, paging one of its tables and reading a single record's full history all left the same entry, and the last of those carries the actual contents of events, the person they concern, and the authority the change was made under.

  Ten reads now leave the same entry either way: which read it was, what was asked for, and how many rows came back. An auditor cannot tell from the record where the data was served from, which is the point — that was never a distinction the log was meant to be making.

  Writing one of those entries is a new capability, and a deliberately small one. The kind of read is drawn from a fixed list, the person it is attributed to comes from the authenticated request and never from anything the caller sends, and neither the timestamp nor the row's identity can be supplied. If the entry cannot be written the read fails rather than returning data whose disclosure went unrecorded — which is the same trade the other path has always made.

- db6a96f: The denial summary can bucket per operation (#1456). `denialFilter` takes an optional
  `groupBy: 'actor-permission' | 'operation'`; with `operation`, `summarizeDenials` and
  `GET …/denials/summary` answer one `{ operation, count, firstAt, lastAt }` bucket per
  operation, busiest first, with the same `total` and filter-free window facts beside it.
  `operation` is nullable in that bucket: refusals that unwound no operation invocation are
  one `null`-keyed bucket, counted toward `total` rather than dropped.
  The answer echoes the grouping it carries as `groupBy`, so `DenialSummary` is now a
  discriminated union on that field — a consumer narrows on it before reading a bucket's
  fields. Absent `groupBy`, the (actor, permission) buckets are unchanged. The dashboard's
  per-operation health panel reads the aggregate instead of counting from a capped page.
- a5d24f7: The Tier-2 drain reaches the deployment that actually holds a scope's outbox (#1334).

  The shared control plane's own `SCOPE` namespace is the module-less placeholder — a hosted scope's events live in its vertical's dispatch deployment. So a drain over the platform's own namespace, which is what binding the sink alone would have run, constructs one empty placeholder DO per active scope per tick, writes an access row for each, and ships nothing: from the lake's side, a fleet with no events.

  `CloudflareScopeHost` gains an `eventDrainDelegation` option on the model of `connectorDelegation`: when it is set, `readUndrainedEvents` and `markEventsDrained` go to the serving deployment, and the access row and the `drainEvents` admin receipt are written on the platform host either way, so an auditor cannot tell which branch served a read from the row it left (K-24). The far end is two new required members of `VerticalScopeHost` — `undrainedEventsLocal` and `markEventsDrainedLocal`, both implemented by the adapter — behind `GET /internal/undrained-events` and `POST /internal/mark-drained` on the platform-gated surface, with `VerticalClient.undrainedEvents` / `markEventsDrained` as the calls. The read is bounded at the door (a `limit` above 1000 is a 400), and the stamp carries the platform's instant through so its receipt and the rows agree.

  The control plane wires the delegation beside the connector one and binds the sink only when it can also reach a vertical: a deployment without `DISPATCH` / `PLATFORM_SECRET` keeps the drain phase skipped rather than running it over placeholders. A scope whose vertical has no serving deployment is recorded as an `event-drain` error for that scope and stepped over — silence is the failure mode this seam exists to remove, so it is not answered with "nothing".

### Patch Changes

- 221f94a: A drained event now carries `causedBy`, so the causal link survives the trip to Tier 2.

  The outbox has stored `caused_by` since #1237 — the event a given event was emitted in reaction to, and the only thing that lets a backwards walk continue past a consumer hop, where neither the operation nor the authorization chain can help. The shape a drain publishes did not carry it. Both adapters read the row with `SELECT *`, so the column was right there, and both then built the result from the envelope plus `operation` and `version` — and the envelope's own parse strips what it does not declare.

  The consequence was not a missing field but a false one: the lake's `caused_by` would have been null on every row, reading as "nothing ever had a cause" rather than "this was never shipped". Sixteen of the outbox's seventeen shippable columns made the trip.

  `causedBy` is required-and-nullable, exactly like `operation` and `version` beside it: the drain always has an answer, and "nothing was being delivered" is spelled `null` rather than by omitting the key. It reads from the outbox column rather than the envelope, on `version`'s precedent — the host stamps it during a delivery, so module code can neither forge nor suppress it.

  The contract assertion lives where a non-null cause actually exists, in the causal-walk test rather than the drain test. A presence check over a directly emitted event would pass just as well against a hard-coded `null`, which is the bug itself; asserting that the drain reports `step1.id` for the consumer-emitted event, and `null` for the one that began the chain, fails on both.

- f4d12b7: `ctx.requestPlatform` refuses the platform-authored `sweep-runs` intent kind, so module code can no longer forge its own schedule and freshness verdicts. The scope sweeper's own enqueue path is unchanged.
- 5dde6a5: `unarchiveScope` pushes the tenant's current permission projection into the scope before flipping it back to `active`. An archived scope sits outside the fan-out's status filter, so a tenant-level revoke that landed while it was archived never reached its local projection, and a bare status flip put that stale projection back on duty until the next tenant-level write or the reconciliation sweep (#1473).
- Updated dependencies [c697b15]
- Updated dependencies [db6a96f]
- Updated dependencies [221f94a]
- Updated dependencies [f4d12b7]
  - @substrat-run/contracts@0.112.0
  - @substrat-run/kernel@0.112.0

## 0.111.0

### Minor Changes

- aaafae3: Every event in an app's history now has a **Why?** beside it, and it answers.

  Open the history of any record and follow one of its events backwards: each step names the event that produced it, back to the request or the scheduled run that set the whole thing off. "This invoice exists because that timesheet closed, because the Monday sweep ran." That chain is read from what was recorded at the time, not reconstructed afterwards and not sampled — so it is the same answer every time, for every event, however long ago.

  The last line of the answer is the part that matters most, because it says how far the trail actually goes. A chain that reached the operation which started it and a chain that ran out of recorded history look identical otherwise, and presenting the second as the first would let someone conclude that an automatic step began work it only continued. So the ending is always stated: this is where it started, or this is where the record stops, or there is more above this than one read follows, or the trail names something the app no longer holds, or — which should never happen — the trail loops back on itself, and the record needs looking at rather than reading further.

  Events recorded before the platform stored causes say exactly that. Nothing guesses at a missing link, and no chain is presented as complete unless it is.

- 1b2506c: Every event in an app's history can now be followed **forwards** as well as backwards: **What did it do?** opens what it set off.

  Each step shows which handlers the event reached, whether they finished, and what they raised in turn — expanding as far as the trail goes. Between this and the existing **Why?**, any event in an app can be opened in either direction: what led here, and what followed from here.

  Handlers are reported in three states that are deliberately not merged. One that finished, one that failed and will be tried again, and one that failed and has been given up on all look alike in the underlying record — and telling a customer something will retry when it will not is the kind of wrong that gets noticed at the worst moment. The number of attempts and the last error travel with each.

  Where an event reached nothing, that reads as "no delivery recorded", and says why it is ambiguous: either nothing handles that kind of event, or the work has not run yet. The record holds arrivals, not their absence, so the two cannot be told apart and the screen does not pretend otherwise.

  There are no timings, on purpose. The platform does not record how long an operation took, and a column of plausible-looking numbers would be worse than an honest absence.

### Patch Changes

- Updated dependencies [f08bfc4]
- Updated dependencies [aaafae3]
- Updated dependencies [1b2506c]
  - @substrat-run/contracts@0.111.0
  - @substrat-run/kernel@0.111.0

## 0.110.0

### Minor Changes

- 8758949: An event now records _why_ it exists, so the trail from a record back to whatever set it off can actually be followed.

  The audit spine already recorded a great deal about every event: who raised it, what authority they held, which invocation it came from, which deployed version was running. None of that is cause. An event raised by a consumer reacting to another event runs on behalf of no invocation at all, so the single most useful question — "this invoice exists; what started that?" — ran out of trail at the first automatic step. The answer existed only in the moment, and was never written down.

  Events raised while another is being handled now carry the id of the event being handled. Following a chain backwards is therefore reading recorded fact, not reconstruction: each step names the one before it, all the way back to the request or the scheduled run that began it.

  Two things this deliberately does not do. It records nothing where there is no cause — an event raised directly by an operation has none, and says so, rather than pointing at whatever happened most recently. And it invents nothing for events already stored: those keep an empty cause, which honestly means unrecorded, because nothing can go back and decide what a past reaction was reacting to.

  Existing apps pick the change up on their own; nothing needs redeploying for the record to start being kept.

### Patch Changes

- Updated dependencies [a195037]
- Updated dependencies [8758949]
- Updated dependencies [d05689d]
- Updated dependencies [0257dbd]
- Updated dependencies [cb88aa1]
  - @substrat-run/contracts@0.110.0
  - @substrat-run/kernel@0.110.0

## 0.109.0

### Minor Changes

- 7aa3ea5: The outbox can be drained (#1334, the scope-side half of Tier 2). Two new
  `HostAdmin` verbs on both adapters: `readUndrainedEvents` reads the events a
  scope has not shipped yet — `drained_at IS NULL`, the column the spine has
  carried since the outbox shipped and nothing has ever written — and
  `markEventsDrained` stamps them once a sink has accepted them.

  They are separate verbs deliberately. Marking before shipping loses events when
  the sink fails; shipping before marking can repeat them, and a repeat is
  harmless — the lake is keyed by event id and every consumer here is already
  required-idempotent. At-least-once is the only one of the two that cannot
  silently lose exact history, which is the whole point of the tier.

  A drained event carries the full envelope plus the two dimensions that live only
  on the column: the emitting `operation` and the `version` the code ran as, which
  #1250 keeps off the envelope on purpose. It also carries `subjectId`, the
  pseudonymous erasure key — shipping payloads out of the scope without the key
  that can find them again would put personal data somewhere an erasure cannot
  follow.

  Marking only ever stamps an UNDRAINED row, so a replayed batch cannot move an
  earlier drain's timestamp forward and misreport when a lake row shipped. It
  returns how many rows it actually stamped, which is what makes that idempotence
  observable — and what the receipt below is written from.

  Declaring a batch shipped is now audited. Domain payloads leaving the platform
  are an egress, and a larger one than the access log's metadata, so the admin log
  gains a `drainEvents` action recording who declared it, for which scope, and how
  many rows it covered — the same evidence `drainAccessLog` already carries one
  tier up. A retried pass that re-marks a batch it already shipped changes nothing
  and records nothing, so the log never grows a row claiming an egress that never
  happened.

  The spine gains an index on `(drained_at, id)`. The drain reads
  `WHERE drained_at IS NULL ORDER BY id`, and no existing index started with that
  column, so SQLite walked the primary key from the oldest event forward. A drain
  retains what it marks, so that prefix only grows: finding the next batch would
  have cost more as a scope aged, regardless of how far behind the drain was.

  No sink yet, and nothing is wired into a sweep: this is the half that needs no
  infrastructure.

- 1e175ce: The outbox can be faceted (#1239 stage 1, the reader). `facetEvents` narrows a
  scope's own events by type and window, groups them by one envelope column
  (`type`, `actor`, `operation`, `version`, `entityType`, `piiClass`) or one
  payload field, and counts — "which currency do the failing pushes carry",
  answered on what the spine already holds, with no new storage.

  **An erased payload is not a missing value, and this is the whole reason it is a
  helper.** A shred keeps the row and drops the content (§5.3), so
  `json_extract(payload, '$.x')` over a shredded event yields exactly the NULL an
  event that never carried `x` yields. Grouped naively, redacted history vanishes
  into a "no value" bucket and a reader sees a clean distribution with no hint
  that part of it was erased. So erased rows are counted in their own total, kept
  out of the buckets, and still counted in the denominator — the event happened,
  whatever it said. A contract test on both adapters shreds a subject mid-test and
  asserts the null bucket does not grow.

  The group-by is a fixed shape rather than interpolated SQL: an envelope grouping
  selects from a known column map, and a payload grouping binds its JSON path as a
  parameter with the field's pattern enforced by the contract.

### Patch Changes

- bb942a5: Scope-local permission fan-out stops projecting into dead scopes. A
  tenant-level write (a role definition, an assignment, a grant, a membership, an
  entitlement, an identity link) fans the tenant's projection into its scopes —
  and it selected them with no status filter, so `archived` and `reaped` rows were
  included.

  A reaped scope's storage was deliberately `deleteAll()`d — _"the bytes are gone,
  so there is no restore"_ — so writing a projection into its Durable Object
  recreated storage for a scope the platform believes dead. Silently, on every
  membership change, and unboundedly in the number of apps a tenant has ever
  archived. The fan-out now targets `provisioning`, `active` and `suspended` only:
  a scope mid-provision pulls the projection itself and one idempotent write beats
  racing that pull, and suspension is reversible, so a suspended scope must not
  come back with a stale projection.

  A reaped scope now also FENCES itself. `destroyStorage` writes its tombstone
  after `deleteAll()` — before would take it with everything else — so a
  projection already in flight when the reap lands is dropped rather than
  recreating the storage. The status filter alone cannot close that window: the
  scope was legitimately live when it was selected. The marker is permanent
  because `reaped` is terminal, which makes it a fence rather than a lock: any
  later write is refused whenever it arrives, with no lifecycle coordination.

  Found while sizing the fan-out for #1343, which the scope-local-permissions
  design named as its open question 1 — "the dashboard's own many-scope tenant is
  the case to size".

- 5200b90: Each hand-written copy of the `_substrat_*` spine DDL now names its counterpart in the
  other adapter, says that a new spine table or column has to be added on both sides, and
  points at `pnpm lint:spine-ddl` as the gate that refuses a divergence — along with what
  that gate does not judge: a table present on a single side, which it reports as a note
  because the adapters legitimately partition the spine differently, and triggers or CHECK
  constraints, which it does not compare at all. Comments only in the adapters; no behaviour
  change.

  The gate itself grew the dimension those comments were overstating. It compared columns and
  nothing else, while the DDL blocks it reads carry about twenty-five `CREATE INDEX`
  statements each — so an index built on one side and not the other passed green, and so did a
  `UNIQUE` constraint, which `PRAGMA table_info` cannot see. It now compares indexes and
  foreign keys as well, read through `PRAGMA index_list`/`index_info` so the comparison is of
  what the query planner has rather than of how the two files spell it, and its self-check
  perturbs the new dimensions on every run like the existing ones.

- Updated dependencies [7aa3ea5]
- Updated dependencies [1e175ce]
- Updated dependencies [4fc7db2]
- Updated dependencies [62f4e87]
  - @substrat-run/contracts@0.109.0
  - @substrat-run/kernel@0.109.0

## 0.108.0

### Minor Changes

- 44b53e4: One record's history is readable above the scope (#1235, the read path).
  `readHistory` has been the sanctioned way to walk an entity's events since #800
  — it pages the outbox, decodes the envelope, and keeps three nullable facts
  distinct that a hand-rolled SELECT reads as missing data (an erased payload, an
  unrecorded authorization chain, nobody impersonating). It was documented in the
  scaffold template, the playbook and three changelogs, and called by nothing in
  the repo, because nothing above the scope could reach it.

  `HostAdmin.entityHistory` lands on both adapters, the vertical serves
  `/internal/history` for a scope whose data it holds, and the control plane
  delegates between them exactly as the table reads do. Cursor-paged rather than
  offset-paged, unlike the table read: the outbox pages by id, so an event
  arriving mid-walk cannot shift a page boundary and duplicate or skip an entry.
  The co-located branch lands a K-24 access-log row naming the entity and the
  count; the delegated branch leaves only the `getScopeRecord` entry the ladder
  itself writes, which is what every delegated scope read on this surface does
  today (#1357).

### Patch Changes

- 5e80e5f: The clock seam says which host honours it. `OperationContext.now()` and the `Clock`
  interface described a host-injectable clock without qualification, while
  `CloudflareScopeHostOptions` declares `clock?: never` — so the kernel, where a builder
  reads the contract, promised a seam one of the two hosts refuses. Both docblocks now
  name the pure host as the one that honours it, why the Durable-Object host cannot, and
  what that costs (expiry transitions asserted on the SQLite host only). Comments and docs
  only; no behaviour change.
- Updated dependencies [5e80e5f]
- Updated dependencies [5cf7ae4]
- Updated dependencies [44b53e4]
  - @substrat-run/kernel@0.108.0
  - @substrat-run/contracts@0.108.0

## 0.107.0

### Patch Changes

- bf9490a: The monotonic floor an event id is minted above now survives the process that held it.
  It used to live only in memory, so a host that closed and reopened — or a scope's
  Durable Object evicted and revived, which happens constantly — began again from the
  clock alone. If that clock had stepped backwards since (an NTP correction is small but
  real), the next id sorted _underneath_ rows already in the outbox, and a reader paging
  `id > <last seen>` was never handed them. Both adapters now seed the floor from the
  scope's own persisted maximum when the scope is opened, so the next id clears what is
  on disk whatever the clock says. The floor is also per scope rather than per host,
  which is the scope `ORDER BY id` is defined over: a busy scope no longer drags a quiet
  one's ids forward. `@substrat-run/kernel` gains `UlidMint.seedFrom(id)` — raise a
  mint's floor to an id already stored, never lowering it, refusing anything that is not
  a ULID.
- Updated dependencies [bf9490a]
- Updated dependencies [4a6c4c3]
  - @substrat-run/kernel@0.107.0
  - @substrat-run/contracts@0.107.0

## 0.106.0

### Patch Changes

- 2956182: An event's id is now minted from the operation's instant instead of the wall clock,
  so the id and the `occurredAt` beside it agree about when — barring a clock that runs
  backwards, where the id holds at the last instant it stamped rather than let a newer
  row sort underneath an older one. This matters because the outbox,
  `readTimeline`/`readHistory` and `ctx.versionOf` all page by `ORDER BY id`
  and treat the id as the cursor — the log was being ordered by a clock nothing else in
  the operation used. `@substrat-run/kernel` gains `createUlid()` (a mint with its own
  monotonic floor, which is what lets an injected clock reach an id) and `ulidTime()`,
  which reads an id's instant back and refuses anything that is not a ULID. A mint now
  also refuses an instant it cannot encode — before the epoch, past the year 10889, or
  not a whole millisecond — instead of returning a string that is not an id.
  `@substrat-run/contract-tests` exports `testMod`, the module its bare operations run
  in, so a suite outside the shared ones can stand a scope up the same way.
- Updated dependencies [2956182]
  - @substrat-run/kernel@0.106.0
  - @substrat-run/contracts@0.106.0

## 0.105.0

### Minor Changes

- 5201683: Release health gets its time axis (#1236, completing the issue). The
  observability seam gains an optional `serviceMetricsSeries` — the same
  invocations bucketed over time, with the backend choosing a bucket width from
  the window and reporting it on every row — and the Cloudflare reader
  implements it. Absent, the route 501s rather than answering an empty series,
  because a chart would draw that as silence.

  On the dashboard, a vertical's Releases panel now opens with 24 hours of
  traffic with every push and go-live drawn on it, as a hand-rolled SVG (the
  shape is bars plus rules; a charting dependency would be more bytes than the
  drawing). The series is zero-filled worker-side so an outage stays a gap
  rather than letting its neighbours join, and markers come from the registry
  rather than telemetry, so a push that produced no traffic still gets its line
  — the most interesting push on the chart. Every promotion draws its own line,
  so a version that was rolled back and put live again shows both go-lives, not
  just the later one. Where the chart cannot be drawn it says so: a plane that
  serves window totals but no time axis, or a window whose traffic exceeds what
  the analytics backend will answer in one page, gets "not available" instead of
  a flat line — a partial answer would render as an outage that never happened.

  And an app's schema history is finally readable: `_substrat_migrations.applied_at`
  has been written since the table shipped and selected by nobody, since every
  reader wanted only the frontier. `scopeAppliedMigrations` (both adapters, plus
  the vertical's own `/internal/migrations` for a scope whose data it holds)
  makes "when did my schema change" answerable, and the app's Observability tab
  lists it. Deliberately a list and not chart markers: a migration applies to one
  scope while traffic is measured per script, and a script serves many scopes.

### Patch Changes

- b282e1c: State the clock seam's adapter asymmetry where a reader meets it.
  `CloudflareScopeHostOptions` now declares `clock?: never` with the reason: the
  host's elapsed-time reads sit on both sides of a boundary — impersonation-session
  expiry and schedule cadence are coordinator-side, while `ctx.now()`, tuple expiry,
  the system-grant check and the projected entitlement reads are inside the ScopeDO,
  which workerd constructs. A clock could reach the first group and never the second,
  and a partial one would carry the pure adapter's signature while disagreeing with it
  on grant expiry. No behaviour change.
- 2338a8b: The `_substrat_schedule_state` spine table now says what it actually holds. Since the
  freshness evaluator landed it has carried two kinds of row — schedule operations keyed
  `module/verb`, and freshness expectations keyed `freshness:<eventType>`, where
  `last_run_at`/`last_status` mean the last _recorded_ time and verdict rather than a run.
  The bootstrap DDL comment on both adapters, the lazy-create sites, and the spine table
  reference in the docs now state both shapes, and are precise about the fact that only
  half of the "the two keys cannot collide" claim is enforced: an event type has passed a
  regex that admits no colon, but a schedule's operation name is an unconstrained string,
  so the other direction is convention. No schema or behaviour change.
- Updated dependencies [5201683]
  - @substrat-run/kernel@0.105.0
  - @substrat-run/contracts@0.105.0

## 0.104.0

### Minor Changes

- dd999a9: A regression names its versions (#1236, unlocking what #1233 parked). Issues
  gain `lastVersion` (the newest version-stamped occurrence, kept through
  unstamped arrivals) and `resolvedVersion` (what `lastVersion` was when the
  resolve verdict landed). Together they are the sentence Sentry's release
  tracking is famous for: "resolved under X, seen again under Y" — the ingest
  already flipped a resolved issue to `regressed` on a fresh arrival, and now
  the flip carries the pair. A reopen or ignore clears the resolution's version
  with its timestamp; the console's issue detail renders the pair on a
  regressed row.

### Patch Changes

- Updated dependencies [dd999a9]
  - @substrat-run/contracts@0.104.0
  - @substrat-run/kernel@0.104.0

## 0.103.0

### Minor Changes

- eebb055: `CloudflareScopeHost.revokeScopeRole(scopeId, principal, roleKey)` — the counterpart `assignScopeRole` went without. A tombstone on the scope's role tuple, as `unassignRole` writes: the principal loses the role's permissions on the next check, a repeat revoke is a silent `false`, and a later `assignScopeRole` grants again (#1161).

### Patch Changes

- Updated dependencies [dc9995c]
- Updated dependencies [dcde11e]
- Updated dependencies [adf6bfb]
  - @substrat-run/contracts@0.103.0
  - @substrat-run/kernel@0.103.0

## 0.102.0

### Minor Changes

- e7115b2: Ops-failure rows carry the error's SHAPE (#1233, first step of the Issues
  view). `opsFailureEntry` gains `origin` (who refused: `platform` / `provider` /
  `unknown`, the #841 attribution) and `code` (the taxonomy code when the refusal
  was one of ours) — both nullable, and a null is a fact: the writer predates the
  columns or could not classify, never a guess. The intent drain already computed
  exactly this attribution for the journal's `last_failure` and dropped it when
  writing the fleet row; now it rides along on both the attempt-ceiling and
  terminal paths. Every other control-plane recorder hands its caught throw to
  `recordFailure`, which attributes in one place — the same posture as the
  `reference = <id>` extraction. `GET /ops-failures` narrows by `code`, so a
  failure class is a column filter, never a message regex — which is what a
  fingerprint-grouped issues view needs to exist at all.
- 3e67ebe: Failures group into issues (#1233, the store). Every ops-failure insert now
  also bumps a row in `_substrat_issues`, keyed by `opsFailureFingerprint` —
  operation + stage + taxonomy code, deliberately never the message — with a
  count, first/last seen, the newest exemplar's message, and a lifecycle:
  `new` on first sight, `resolved`/`ignored` as staff verdicts
  (`HostAdmin.setIssueStatus`, audited with the before/after diff), and
  `regressed` written only by ingest when a fresh arrival lands on a resolved
  issue. An ignored issue stays ignored. The issue row OWNS its counters — the
  evidence beneath it self-prunes at 90 days, and a count must survive its own
  exemplars — and outlives its last occurrence by 180 days, long enough for a
  regression to be recognizable. Failure rows carry their `fingerprint` too,
  so `listOpsFailures({ fingerprint })` walks one issue's exemplars.
  `HostAdmin.listIssues` reads the groups newest-last-seen first; no cursor by
  design, because grouping IS the compression. The 577-attempt intent of #570
  would have been one issue with a rising count from attempt 2.

### Patch Changes

- 46051ee: Connecting Fortnox from the dashboard works on the hosted platform. Every consent
  round ended in "the exchange with Fortnox failed" while the same round passed
  locally: the callback handed the connector the bare global `fetch`, the connector
  calls it as a method, and the Workers runtime refuses that (`Illegal invocation`)
  before the code exchange is ever sent — Node's fetch does not, which is why nothing
  local saw it.

  The kernel now exports `globalFetch`, the runtime's fetch as a `FetchLike` — an arrow
  over the global, so the receiver is never in play, and the one place the structural
  cast lives. Every host default (`options.fetch ?? globalFetch` in both adapters) and every
  connector handoff (the control plane's probes
  and sweep, the dashboard's consent callback) uses it, and a new `lint:bound-fetch`
  gate refuses the bare global handed on in any spelling, since no suite can reproduce
  the refusal. The custom-hostname provisioner keeps its DOM-typed `FetchFn` — a real
  `fetch` is not assignable to `FetchLike` under strict TypeScript, so an injected
  DOM-typed fetch must not need a cast there — and its default is the bound global, which
  is that type with no conversion.

- Updated dependencies [46051ee]
- Updated dependencies [e7115b2]
- Updated dependencies [3e67ebe]
  - @substrat-run/kernel@0.102.0
  - @substrat-run/contracts@0.102.0

## 0.101.0

### Minor Changes

- 306b893: Declared freshness expectations (#1232): a module may declare that a scope
  should keep seeing an event — `freshness: [{ eventType: 'receipt.landed',
within: { hours: 24 } }]` — and the platform judges it where the evidence lives.
  The expectation is refused at parse when it names a type the module neither
  emits nor consumes (a typo would read as permanently stale forever), flattens
  into the deploy manifest like `schedules`, and is evaluated during the
  scope-side sweep pass — one indexed `MAX(occurred_at)` read of the scope's own
  outbox, never a control-plane read of event history. Verdicts land as a third
  sweep-run kind, `freshness`, with the judged event type as its own dimension
  (never smuggled into `operation`) and the newest evidence in a new `observedAt`
  column — so a HEALTHY row can still say "last receipt 3h ago".

  Freshness writes on verdict CHANGE plus an hourly heartbeat, deliberately unlike
  schedules: its steady state is `ok`, so per-pass rows would flood the strip with
  green while the heartbeat keeps "no rows" unambiguous (a missing hourly row is a
  stopped evaluator, at exactly the resolution a 24-hour expectation needs). The
  `skipped` outcome means never-observed — a brand-new install must not open red.
  The evaluator is deliberately NOT gated on the module's system grant (freshness
  is a read of the scope's own outbox; the grant tuple only exists for modules
  with permissioned schedules, and gating would silently disable the module shape
  that needs this most), and a freshness-only module registers through its own
  registry rather than the schedule map that would have dropped it. Duplicate
  declarations of one type collapse to the tightest window — one row per
  (scope, eventType), or the drain's dedupe index would eat one. CP-less verticals
  report through the same batched sweep-runs intent, now kind-discriminated with
  old payloads defaulting to `schedule` and meaning exactly what they meant.

### Patch Changes

- Updated dependencies [b61c4d5]
- Updated dependencies [306b893]
  - @substrat-run/contracts@0.101.0
  - @substrat-run/kernel@0.101.0

## 0.100.0

### Minor Changes

- fcd2047: Deploy injects the version identity, and the outbox gains the signals `version`
  dimension (#1242, the deferred half of #1231's outbox stamp). Every upload —
  fresh archive script and in-place serve alike — now carries a
  `SUBSTRAT_VERSION_ID` plain-text binding naming the version REGISTRY id it
  deploys; `plain_text` is not in `keep_bindings`, so an in-place serve refreshes
  it to the version actually being served. Both adapters stamp that id into a new
  nullable `_substrat_outbox.version` column at emit, beside `operation` —
  ALTERed into existing scopes, and re-applied after a legacy dump replay like
  every other additive spine column.

  The id is configuration handed in at the seam (the binding on Cloudflare, a
  `versionId` host option on pure SQLite) — never read from the co-located
  directory, so dev/CI/self-host and production stamp from the same kind of
  source. Unconfigured, rows read NULL: unstamped, not a guessed value. The
  version stays out of the `DomainEvent` envelope — it is a fact about the
  process, not event data for module code to branch on.

- 0cd3055: A hosted vertical's schedule outcomes reach the platform's sweep record (#1232,
  closing the CP-less gap the last release named). The scope sweeper batches each
  pass's per-schedule outcomes — skips included, stamped with PASS time and the
  version whose code actually ran (`env.SUBSTRAT_VERSION_ID`) — into one
  `sweep-runs` platform intent per scope, which the control plane's drain lands in
  `_substrat_sweep_runs` with identity proven by the scope the intent lives in,
  never read from the payload. Telemetry gets its own low sub-cap on the journal
  and DROPS rather than throws when full: a pass must never fail, or starve a
  provision-sibling's slot, because its record could not be queued.

  The write is now idempotent on (intent id, unit) — a new nullable `request_id`
  column with a unique index and an ignore-on-conflict insert — so a replayed
  drain writes nothing twice, while the direct sweep path (no request id) dedupes
  nothing, as two real passes are two facts. `SweepRunInput` gains optional `at`
  (a drained batch keeps pass time; drain time would skew every freshness read)
  and `requestId`. The template's sweeper wires the version accessor; existing
  workers compile untouched — the accessor and the host method are optional, and
  a pass on a pre-widening deployment reports nothing, exactly as before.

- 8912fb8: Sweep passes leave a durable record (#1232, tier 1 of the signals plan). A new
  directory table, `_substrat_sweep_runs`, holds one row per unit outcome per
  pass — each connection swept, failed, or skipped ("bound but no sweeper" is now
  a stored fact, not an absence), and each schedule fired, failed, or skipped —
  dimension-stamped per #1231 and retention-bounded at 14 days, pruned on write.
  `ScheduleRunReport` gains an additive `runs` list (both adapters' drivers fill
  it) because the counters alone cannot say WHICH schedule fired.
  `HostAdmin.recordSweepRun`/`listSweepRuns` follow the ops-failures shape:
  fire-and-forget writes, access-logged reads, ULID cursor, newest-first.
  `runPlatformSweep` takes an optional `recordSweepRun` seam; unset, a pass
  records nothing, exactly as before.

  Stated plainly rather than left as a silent hole: schedule rows cover
  directory-backed sweeps (self-host, dev). A HOSTED vertical's schedules run in
  its own scope sweeper with no control plane in reach, so its schedule facts are
  not in this table yet — that is the deferred CP-less half of #1232, and until it
  lands the dashboard view reads connector health fleet-wide but schedule health
  only where the platform sweep itself runs the schedules.

### Patch Changes

- Updated dependencies [0cd3055]
- Updated dependencies [4b159da]
- Updated dependencies [d1a5a58]
- Updated dependencies [8912fb8]
- Updated dependencies [6b3e466]
  - @substrat-run/contracts@0.100.0
  - @substrat-run/kernel@0.100.0

## 0.99.0

### Minor Changes

- 8e29866: The signals dimension vocabulary lands (#1231): `@substrat-run/contracts` gains
  `SIGNAL_DIMENSIONS` and `signalStamp` — the one set of names
  (`tenant / scope / vertical / version / operation / eventType / connection`) every
  observability-facing record is stamped with, defined once so a chart, a failure list and
  a graph node all mean the same thing by `version` and an aggregate can click through to
  its exemplars with filters intact.

  Two facts move under it immediately. Ops-failure rows (#559) now carry the `version`
  dimension — the version-registry id the failure happened under, stamped at the preview,
  provision and intent-drain write sites, filterable via `listOpsFailures` and
  `GET /ops-failures?version=…`, with an old row's NULL reading as "predates the stamp" —
  which is what lets a failure be read against the push that produced it. And the
  observability seam's `RecentLogEvent.eventType` (the Workers invocation shape:
  `fetch`/`rpc`/`scheduled`) is renamed `invocation`, because the vocabulary reserves
  `eventType` for a DOMAIN event's type and that field was the one place the two could be
  confused in a filter.

- 02793d9: An operation's emitted events now name it (#1231). The outbox envelope gains an
  optional `operation` — the exact `invoke()` string (`ticket0/answer`,
  `attachments.upload`; a scheduled emit carries the schedule's own operation) —
  stamped kernel-side on the K-34/K-42 pattern, so module code can neither forge
  nor suppress it. Both adapters store it in a new nullable `_substrat_outbox`
  column, ALTERed into existing scopes; a legacy row reads as unrecorded.

  A CONSUMER-emitted event deliberately stays unstamped: a consumer runs on behalf
  of no operation, and NULL says so — no synthesized pseudo-name pollutes the
  dimension. `readHistory` surfaces the field on `historyEntry` (`operation:
string | null`, whose null honestly carries both "consumer emit" and "predates
  the column"); the thin `timelineEntry` deliberately does not.

### Patch Changes

- Updated dependencies [e398034]
- Updated dependencies [28a82c0]
- Updated dependencies [d124e9a]
- Updated dependencies [8e29866]
- Updated dependencies [02793d9]
  - @substrat-run/contracts@0.99.0
  - @substrat-run/kernel@0.99.0

## 0.98.1

### Patch Changes

- Updated dependencies [551d0cf]
  - @substrat-run/contracts@0.98.1
  - @substrat-run/kernel@0.98.1

## 0.98.0

### Minor Changes

- 05de166: Role assignment is now bounded by the assigner's own authority (K-21, membership.md §5.1). A principal may assign role `R` at node `N` only if they already hold every permission `R` carries at `N` — the rule that makes "assignment invents no authority" true rather than merely plausible. Without it the checkpoint that reviews role _definitions_ protected nothing: an `admin` assigning themselves `owner` widens no role, calls no `defineRole`, and appears in no permission diff.

  Module code asks `ctx.canAssign(roleKey)`, which answers `{ covered, missing }` — the missing keys, because that is the refusal a person can act on. It is a bound and not a permission check: the operation still opens with its own `assertAllowed(await ctx.check(…))`, which answers _may you manage members at all_ where this answers _may you confer this much_. Removal takes the same bound, since a junior admin who can strip a role they could not have granted can lock an owner out of their own tenant.

  Underneath, `PermissionChecker` gains `covers(subject, required, node)` — one resolution of the subject's effective set compared against the role, rather than N walks of the same tuples for an N-permission role. It is narrowing-aware, which is the load-bearing part: only authority held at the node counts, so an entity-narrowed grant does not satisfy the bound for the unnarrowed permission — otherwise sharing one record would launder into authority over every record by way of assignment. Membership still expands, because authority held through an org is authority that can be conferred. Both adapters implement it and a contract suite holds them to the same eight answers.

### Patch Changes

- ee70af5: Permission evaluation is one implementation again. The kernel now owns the four-rule
  tuple algebra (`createTupleEvaluator`), and each adapter supplies only a
  `PermissionTupleReader` — where its tuples live and how they are read. Behaviour, proofs
  and both adapters' public surfaces are unchanged.
- Updated dependencies [05de166]
- Updated dependencies [07203fb]
- Updated dependencies [ee70af5]
  - @substrat-run/contracts@0.98.0
  - @substrat-run/kernel@0.98.0

## 0.97.0

### Patch Changes

- Updated dependencies [9fcfebc]
- Updated dependencies [59121f6]
  - @substrat-run/contracts@0.97.0
  - @substrat-run/kernel@0.97.0

## 0.96.0

### Minor Changes

- db5a3da: A push now repairs its own installs. A scope records which version its provision hook last ran against (`provisionedVersionId`), and the platform sweep re-runs the provision for any scope serving code that hook has never seen — so a vertical that starts minting a new service principal reaches the installs that predate it, instead of failing on them forever. `HostAdmin.markScopeProvisioned` is the receipt; both adapters carry it and the contract suite holds them to the same behaviour.

### Patch Changes

- Updated dependencies [db5a3da]
  - @substrat-run/contracts@0.96.0
  - @substrat-run/kernel@0.96.0

## 0.95.1

### Patch Changes

- d9ab34d: Every site that replays a scope dump judges it first

  A dump names its own tables and columns and carries its own schema text, and all
  three reach SQL as text — a bind parameter can stand in for a value but never for an
  identifier, and never for a `CREATE TABLE`. `substrat scope pull`/`restore` were
  hardened for this already; the three server-side replay paths were not, and one of
  them is the hosted scope restore.

  Two problems, and the second is the larger. Names were interpolated behind double
  quotes, which a crafted name closes. And executing a table's schema ran _every_
  statement the text contained — `db.exec` on SQLite and `SqlStorage.exec` on a Durable
  Object both do — so anything appended to an honest `CREATE TABLE` ran too, with
  entirely plain identifiers that no name check would have caught.

  A dump is now refused unless its names are plain SQL identifiers, each table is
  listed once (case-folded, as SQLite resolves them), and each table's schema is
  exactly one `CREATE TABLE` for the name it is listed under. The checks live in
  `@substrat-run/contracts` beside the schema they judge, so the rule is stated once
  rather than three times and fixed in one of them.

  Restoring a dump whose schema carries a second statement now fails instead of
  silently loading part of it. No dump `exportScope` produces looks like that.

- Updated dependencies [d9ab34d]
  - @substrat-run/contracts@0.95.1
  - @substrat-run/kernel@0.95.1

## 0.95.0

### Patch Changes

- Updated dependencies [f065a84]
- Updated dependencies [7bf77df]
  - @substrat-run/contracts@0.95.0
  - @substrat-run/kernel@0.95.0

## 0.94.0

### Minor Changes

- 1fc01d3: `ctx.sql` now refuses to write the platform spine. "Never write `_substrat_*`" was a
  source rule only, and the source scan does not run on the hosted push path — so a
  module could forge a grant, rewrite an announced event or drop the migration journal
  through the same connection the kernel writes them with. Both adapters wrap their
  module-facing connection in the kernel's new `guardSpine`; reads of the spine,
  including the ones that feed a timeline projection, are unchanged.

### Patch Changes

- 692cb92: An expiry written with a UTC offset no longer outlives itself. `Instant` accepts an
  offset on the wire and now normalises it to the equivalent `Z` text at the parse, so
  the lexicographic comparison every expiry check uses agrees with chronological order —
  a grant that expired an hour ago is refused whichever zone it was written in.
- 24b6855: Hostname resolution now filters `status = 'active'` in SQL on the Cloudflare adapter too,
  the way the SQLite adapter already did. The router's read (`readRoute`) is separate from
  the admin read and carries no scope status, so a suspension re-check cannot creep into the
  router; a new contract test covers refusing a name a live scope holds and reclaiming one an
  archived scope released.
- Updated dependencies [692cb92]
- Updated dependencies [c9f3bac]
- Updated dependencies [e6dbb7b]
- Updated dependencies [568ba88]
- Updated dependencies [1fc01d3]
- Updated dependencies [35147a9]
  - @substrat-run/contracts@0.94.0
  - @substrat-run/kernel@0.94.0

## 0.93.0

### Minor Changes

- df4ffd1: Meter 3, for model usage (#1054, step 3). A vertical's model host raises each `ModelUsageLine` as a `model-usage` platform intent; the control plane's drain records it in the directory's `_substrat_model_usage` ledger, idempotent on the intent id (a replayed drain writes nothing twice) and refusing a line attributed to any tenant, scope or vertical other than the one being drained. `HostAdmin` gains `recordModelUsage`, `listModelUsage` and `summarizeModelUsage`; the fold (`foldModelUsage`) is the kernel's, so both adapters quote one number — list price summed exactly, the platform's margin (`MODEL_MARGIN_PERCENT`, default 20, applied at read time) beside it, unpriced calls counted rather than folded in as $0. `GET /model-usage` and `GET /model-usage/summary` serve it; the console's Meters view shows it beside meters 1 and 2.

### Patch Changes

- Updated dependencies [722c2cc]
- Updated dependencies [df4ffd1]
- Updated dependencies [0a536b7]
  - @substrat-run/contracts@0.93.0
  - @substrat-run/kernel@0.93.0

## 0.92.1

### Patch Changes

- @substrat-run/contracts@0.92.1
- @substrat-run/kernel@0.92.1

## 0.92.0

### Minor Changes

- 7843c4f: The client half of a request, normalised once. `@substrat-run/contracts` gains `ClientContext` — the browser, OS and device kind parsed out of the `User-Agent` (`parseUserAgent`), the preferred language, and a geo (country, region, city, timezone, continent) — plus `clientContextOf(headers, geo?)` to build one from the headers every host has. `@substrat-run/adapter-cloudflare` gains `cloudflareClientContext(request)` / `cloudflareGeo(cf)`, the one place `request.cf` is read: Cloudflare's `T1`/`XX` country sentinels become null, the region is the name rather than the code, and latitude, longitude and postal code are not carried. No IP address in either.

  ticket0 stores it: `ticket0/widget-start` takes an optional `client`, the widget surface supplies it from the request (the worker via the Cloudflare adapter, the dev server from headers alone), `ticket0_widget_openings` and `ticket0_widget_sessions` each grow the same eleven nullable columns for it (the opening records them, the first message carries them onto the session), and a new staff read `ticket0/widget-session` (`GET /conversations/{id}/widget-session`, `conversation:read`) returns the latest session minus its token hash. The inbox rail shows it as "Safari 17 on iOS · Stockholm, Sweden · 03:12 their time".

### Patch Changes

- Updated dependencies [7843c4f]
  - @substrat-run/contracts@0.92.0
  - @substrat-run/kernel@0.92.0

## 0.91.1

### Patch Changes

- @substrat-run/contracts@0.91.1
- @substrat-run/kernel@0.91.1

## 0.91.0

### Patch Changes

- Updated dependencies [75bd27c]
  - @substrat-run/contracts@0.91.0
  - @substrat-run/kernel@0.91.0

## 0.90.1

### Patch Changes

- Updated dependencies [7b50231]
  - @substrat-run/contracts@0.90.1
  - @substrat-run/kernel@0.90.1

## 0.90.0

### Minor Changes

- 3561f7f: Act as a principal with the real actor preserved (K-42)

  Supporting a customer's live vertical meant asking them to screenshot things: there was
  no supported way to see what a named principal sees, and the only impersonation in the
  tree was the `ALLOW_DEV_HEADER` dev bypass. Every platform grows this surface eventually,
  and the version that grows by itself is a session swap that loses the real actor — which
  is exactly the version that fails an audit.

  An impersonated operation now carries **two** actors:

  ```ts
  const session = await host.admin.beginImpersonation(staff, {
    tenantId,
    scopeId,
    principal: anna,
    reason: "ticket #4182 — the invoice screen is empty",
    // minutes: 15 by default, capped at IMPERSONATION_MAX_MINUTES
    // mode: 'read-only' by default
  });
  const stub = await host.getImpersonatedScope(session.id, tenantId, scopeId);
  await stub.invoke("callout/list-orders"); // answers as Anna
  ```

  The permission model answers about the **impersonated** principal, through the ordinary
  checker with no override branch — so a session against a principal who holds nothing is
  refused precisely where that principal would be. The staff actor rides beside it as a
  kernel-stamped `impersonation` on the outbox envelope, the denial row and the
  platform-intent journal, on K-34's pattern: absent from `DomainEventInput`, so module
  code can neither claim a session nor drop one. It is absent from `ctx` too — a vertical
  that could read the session could hide rows from it.

  **`read-only` is the default, and it is a mechanism rather than a promise.** The
  effecting verbs (`emit`, `requestPlatform`, `grant`, `revoke`, `link`) refuse by name,
  and the transaction is rolled back instead of committed — which is what holds when a
  handler writes a row with plain `ctx.sql.exec` and calls none of them. The operation
  still runs and still answers; only the writes do not survive.

  Sessions are bounded and reason-carrying, admin-logged **before** they can be used
  (K-33's failure ordering), and re-read on every invoke rather than once at the door — a
  stub is a capability, so a session checked only when it was minted would expire for
  everybody except the one caller holding it. `endImpersonation` closes one early;
  `listImpersonations` reads the log and is access-logged like every other staff read.

  Both adapters, held to one shared `impersonationContractSuite`. Additive throughout: the
  new envelope, denial and intent fields are optional, and a null means "nobody was
  impersonating" rather than "unrecorded".

### Patch Changes

- Updated dependencies [ec1f8e8]
- Updated dependencies [3561f7f]
  - @substrat-run/contracts@0.90.0
  - @substrat-run/kernel@0.90.0

## 0.89.0

### Minor Changes

- 2352a3b: Every surface answers problem+json — and the message-matching goes with it

  `/openapi.json` has said `application/problem+json` on every error response since the error
  model's first phase. Nothing served one. Seven verticals, the scaffold template and the
  control plane each hand-rolled a handler that read a status out of an error's **prose** —
  `/not found/` → 404, `/out of stock/` → 409, `/cannot edit|frozen|already/` → 409 — and
  answered `{ error: "<message>" }`. This is phase 4 of #113: the transports read the code.

  ```http
  409 Conflict
  content-type: application/problem+json
  ```

  ```json
  {
    "type": "https://substrat.net/errors/conflict",
    "title": "Conflict",
    "status": 409,
    "detail": "out of stock: SKU-14 — 2 available, 5 requested",
    "code": "conflict",
    "reason": "out_of_stock",
    "instance": "/api/op/shop/add-to-cart",
    "error": "out of stock: SKU-14 — 2 available, 5 requested"
  }
  ```

  **The patterns were not kept as a fallback; the throw sites were typed instead.** A regex
  table living beside typed throws is a table nobody maintains. So 73 raw `new Error(...)`
  across the six verticals became `substratError('conflict', …, { reason })` — the platform
  owns the code, the vertical owns the reason — and the two platform refusals every vertical
  had independently hand-matched (`unknown operation`, `operation not entitled`) are typed in
  the adapters and the kernel where they are raised. Seven `onError` handlers are one line
  each now. `problemResponse(c, err)` is exported from `@substrat-run/vertical-host` and is
  what the scaffold template ships with.

  **A body with no `code` is information.** Two failures reach a transport that the closed
  taxonomy cannot name: a throw nobody typed (answered with the caller's 400, deliberately —
  an unrecognised throw must not claim to be the platform's fault) and a status raised
  somewhere else (a downstream vertical's refusal, a Durable Object fault's 502). Those get
  RFC 9457's `about:blank` form — status, message, no code — because inventing one would put
  our vocabulary on a failure we cannot describe, and a client switching on `code` would
  match it. `problem.code` is optional in the schema for exactly that reason, and the absence
  doubles as a visible to-do list: every one marks a throw site still untyped.

  **Nothing breaks.** `error` still duplicates `detail` on every body, which is why roughly
  thirty contract-suite assertions on message text, and every SPA in the repo, went green
  untouched. It goes in phase 5, along with the last patterns; `detail` is what to read.

  Three deliberate exclusions, stated rather than hidden:

  - **`engine-booking`'s `SlotUnavailable`** publishes its own `code = 'SLOT_UNAVAILABLE'`,
    which both RallyPoint clients switch on. An engine surface evolves additively only, so
    retyping it is a dual-emit through a deprecation window — `demos/rally` answers it by
    hand and says so.
  - **`demos/auth-server`** is an OIDC issuer whose OAuth endpoints owe RFC 6749 error
    bodies, where `error` is an OAuth code rather than a message. Merging the two
    vocabularies on one surface is the OAuth work's call, not a transport sweep's.
  - **The control plane's 23 remaining patterns** cover untyped `HostAdmin` throws. The table
    names a **code** per row now instead of a status, so an entry says what the failure IS and
    the status follows from the catalog — the two can no longer disagree.

  **Statuses moved, and that is the point.** A vertical's default for anything its pattern
  list did not recognise was the caller's 400, so every domain refusal that did not happen to
  say "not found" arrived as one: `cart is empty`, `discount code expired`, `the club is
closed on 2026-08-25`, `no employment terms set`, `only a submitted expense can be decided`.
  Those are 409 now — the request was well-formed and the state refused it — and `no such
plan` / `no such credit pack` are 404, which their wording had hidden from the pattern that
  would have caught them. No client in the repo branches on those statuses (the demo SPAs
  read `{ error }`, and only Todo's reads a status at all, for 403), so this lands as a
  correction rather than a break.

  One outright fix falls out: Manyfold's public delivery read of an unpublished slug answered
  409, because `not published` sat in an app-level pattern list that meant "conflict". It is a
  404 — the entry does not exist yet.

- 4f612fc: A retried write is free — `Idempotency-Key`, the recorded response, and the 409

  A client whose request times out does not know whether the work happened. It retries, and
  there is a second work order. Agents make this acute rather than novel: they retry more
  aggressively than people, and faster. A client now sends a token it chose, and the same
  token on the retry returns the first response instead of doing the work again:

  ```http
  POST /api/workorders
  Idempotency-Key: dispatch-4471
  ```

  ```http
  200 OK
  Idempotency-Replayed: true
  ```

  **Nothing is declared, which is the difference from #129.** Every operation on an unsafe
  method honours the header, because a retried write creating a second entity is a hazard on
  all of them — where a lost update is a hazard on the field-bag shape alone, which is why
  `concurrency` is opt-in and this is not. The client opts in by sending a key; the server
  never requires one. Callout's end-to-end test proves exactly that: a vertical that changed
  nothing gets it.

  The seam is the one #129 asked for rather than a second interception point beside it.
  `InvokeOptions` already said so — _"`If-Match` and `Idempotency-Key` are ONE precondition
  pass at one point in the invoke"_ — so this declared into that bag, and the mount reads two
  headers where it read one.

  **The recording is written inside the operation's own transaction**, and three properties
  fall out of that placement rather than from mechanisms of their own:

  - **A failed request is retried, not replayed.** The operation threw, the transaction rolled
    back, and the recording went with it. Nothing to find, so the retry executes — correctly,
    because nothing happened the first time. Recording failures would have meant deciding
    which of them are permanent, and a retry after a 500 is the most ordinary thing a client
    does.
  - **A replayed response describes work that committed.** There is no window in which the
    recording exists and the rows it describes do not.
  - **A concurrent retry cannot slip past.** Invocations serialise per scope in both adapters,
    so the duplicate takes its turn after the first has committed. Every other implementation
    of this needs an in-flight state and a "still processing" 409; this one does not, and that
    is a property of the host rather than something to rely on quietly.

  Four things this had to get right:

  - **A key belongs to the subject that sent it.** Two clients will both choose `1`. The row
    is keyed `(subject, key)`, so a cross-principal replay is not a check someone could
    forget — it is a row that cannot be reached.

  - **A key names one request.** The fingerprint is SHA-256 over the operation and its
    **parsed** input — parsed, so a retry omitting an optional field the original sent at its
    default value is still the same request. Same key, different request is `conflict` (409),
    never the earlier response: a client handed an answer to a question it did not ask will
    act on it.

  - **Unrecordable fails closed.** A result over 128 KiB records the key with no body, and a
    replay of it is refused rather than executed again. The original did complete, so
    re-running is the one answer that is certainly wrong.

  - **An unacknowledged key is refused.** Same shape as #129's skew check and a sharper
    failure: an old ScopeDO that drops `ifMatch` skips a comparison, while one that drops the
    key **runs the operation** and returns 200. The DO acknowledges, and a coordinator that
    sent a key and sees no acknowledgement refuses the success.

  **Opting out is a line someone wrote.** An operation whose response must not be recorded —
  a freshly minted secret, a one-time token — declares `idempotency: false`, and the host then
  refuses the header rather than silently storing the response or silently executing twice.
  Opt-out rather than opt-in because the two read differently in a diff: a missing opt-in is
  invisible, while `idempotency: false` is something a reviewer can ask about.

  Retention is **24 hours**, pruned opportunistically inside the transaction that adds a row —
  no sweeper, no second schedule, and a fleet that never sends a key never pays for it. The
  window is not only a storage bound: a recorded response is a second copy of what the
  operation returned, sitting outside the erasure path that reaches the outbox. A copy that
  expires in a day is defensible; one that never expires is a second database of personal data
  with no owner.

  No new error vocabulary. `conflict` has been in the closed taxonomy since #113, and both
  refusals narrow it with a `reason` slug (`idempotency_key_reused`,
  `idempotency_replay_unavailable`) rather than inventing a code.

  Two things worth knowing about the emitted document. The header is documented on every
  unsafe operation rather than per declaration — that IS the surface, and a client made to
  work out which writes are retryable will assume none of them are. And it appears only where
  `mountOperations` serves the route: Meridian's and Manyfold's `openapi.json` are unchanged
  because they hand-write their `/api/op/*` route and pass no options to `invoke`, so
  documenting the header there would advertise a behaviour those servers do not implement.

  A replay is **not** a fresh authorization — the recorded response is returned without
  running the handler, and the permission check lives inside the handler. What bounds it is
  that a caller only ever reaches responses it received itself, and that the window is a day.
  Stated in `kernel/src/idempotency.ts` rather than discovered, because the alternative —
  re-running the operation so the permission can be re-checked — is the duplicate execution
  this exists to prevent.

  Verified: an 11-case contract suite on both adapters, including across the real ScopeDO hop,
  mutation-checked; 4 mount tests; 3 end-to-end HTTP tests against Callout's real route table
  proving a retried `POST` opens one work order. Full suite, typecheck, boundary-lint and all
  15 generated-file gates green. No migration diff; no permission surface change.

### Patch Changes

- Updated dependencies [c601b68]
- Updated dependencies [2352a3b]
- Updated dependencies [4f612fc]
  - @substrat-run/contracts@0.89.0
  - @substrat-run/kernel@0.89.0

## 0.88.0

### Minor Changes

- 04c61c1: kernel: the denial log gets a reader (`listDenials`, `summarizeDenials`)

  K-35 shipped the write side in both adapters four weeks ago. Every enforced `assertAllowed`
  denial in production has been recorded since — actor, permission, node, operation, `at` —
  written as a fresh autocommit _after_ the rollback that would otherwise erase the evidence
  of itself. **Nothing read it.** K-35 said so in its own last clause: the directory-side
  surfacing "rides §5.4's admin-query RPC, unbuilt". The only consumer in the repo was a
  contract test (#867).

  That left the platform's three logs two-thirds built and asymmetric: `_substrat_admin_log`
  holds staff mutations and is readable in the console, `_substrat_access_log` (K-24) holds
  staff reads, and `_substrat_denials` (K-35) held refusals for nobody. It is the log that
  matters most of the three, because it is the stronger kind of evidence. A generated
  conformance report says _"we attempted the attack in CI at commit X"_; these rows say _"on
  your data, in production, here is every refusal, by whom, against which key"_.

  **The §5.4 RPC turned out to be built.** This is its first caller in the sense the decision
  meant — two `HostAdmin` reads (`listDenials`, `summarizeDenials`), served as
  `GET /tenants/:t/scopes/:s/denials[/summary]`, reached through the same delegation ladder as
  the table reads: a hosted scope through its vertical's platform-gated `/internal/denials`,
  a co-located one locally. Same `PlatformActorId`, same K-24 access-log entry, same K-3
  `(tenantId, scopeId)` cross-check failing closed on a mismatch. Reading the denial log is
  itself logged. The §7 bound holds unchanged: directory metadata and denial rows, never
  tenant business data.

  **Both of K-35's hedges were built rather than deferred, because both are load-bearing.**

  _Rate-bucketing._ K-35 called it sanctionable up front, and the reason is not tidiness: a
  probing client mints unlimited rows, so a newest-first page of 200 shows 200 rows from one
  prober and hides everyone else — the read fails exactly when it matters. So the bucketed
  view is the default surface, not a refinement, and it is ordered **by count**, which is what
  keeps the quiet actor on the page beside the loud one. Buckets are (actor, permission) —
  K-35's own "first occurrence + count per actor/key/window" — and carry `COUNT(DISTINCT
operation)` beside the count, because one operation refused four hundred times is a broken
  screen or a misconfigured role while the same count across a dozen is someone walking the
  surface.

  _The window is not a retention policy._ Rows drain rather than expire (K-24's split), and
  until a Tier 2 sink exists the window simply **is** the retention. So the summary reports
  the log's oldest and newest held rows computed **ignoring the filter** — a fact about the
  log, not about the query. That is what stops an empty result being read as "this never
  happened" when the truth is "we no longer hold that far back", and an empty log reports a
  null window rather than a fabricated instant.

  Both adapters answer from one shared SQL builder (`kernel/denial-query.ts`), the same shape
  `platform-request-query.ts` uses, so the pure-SQLite host and the Durable Object cannot
  drift on what "newest" means or what a bucket groups by. The filter takes the **logical**
  actor — a bare principal ULID — and normalizes to the stored `JSON.stringify` encoding, so
  no call site has to know how the writer spells it.

  Ten contract-suite tests run against both hosts, including the DO path. Three of them pin
  properties rather than plumbing: that buckets are count-ordered so a flood cannot hide a
  quiet actor, that a window bound narrows `total` and never the window, and that a bare
  `ctx.check` a module branches on writes no denial — K-35's deliberate silence, asserted
  through the read surface an operator actually sees.

  The console renders it per scope, bucketed, with the window stated in the card's own caption.

- cabd449: kernel: an entity's version is the last event's ULID (`ctx.versionOf`)

  Two users edit the same customer and the last write silently destroys the first. Nothing in
  the platform could refuse that, because nothing could say which revision of a row a caller
  had read — no entity table carries a version, and `precondition_failed` (412) has sat
  declared-but-unraisable in the error taxonomy waiting for one (#901, unblocking #129).

  **The version already existed.** `_substrat_outbox` has recorded `entity_type` and
  `entity_id` against a monotonic ULID `id` since it was written, on every event, for every
  module. Every mutation that followed the fat-event rule already versioned the thing it
  touched; nothing had ever read it back. So this adds `ctx.versionOf(ref)` — the ULID of the
  last event about an entity, or `null` if there has never been one — and an index that makes
  it a seek.

  **The rejected design is the interesting half.** This began as a `_version INTEGER` column
  on every entity table, added at the moment DDL derivation makes it cheap. That was filed as
  time-boxed and urgent, and it was the wrong shape for two reasons that are not about cost.

  The only way to make a column unforgettable is a trigger emitted per table — and a trigger
  is SQLite, replicated into ~73 tables, re-derived for every vertical authored afterwards.
  The scope-host contract is not a SQL contract; `query`/`exec` are how _these two adapters_
  happen to serve it, and a guarantee expressed as DDL cannot be honoured by an adapter that
  is not SQLite. The spine version is one method with an adapter-private implementation: same
  guarantee, no vertical carries it, no adapter is bound to SQLite to provide it. It also
  means there is no window — a spine fact is not time-boxed by DDL derivation at all, so this
  no longer gates that work.

  The ULID earns the job on four properties, each verified rather than assumed. It is
  **monotonic** (`ulid()` uses the spec's monotonic factory, which the outbox's `ORDER BY id`
  already depended on, so two events in one millisecond still compare in creation order). The
  outbox is **never pruned** — it drains, it does not expire. It **survives erasure**: a shred
  nulls `payload` and keeps the row, so an erased entity can still refuse a stale write rather
  than failing open at the worst possible moment. And it is **unforgeable**, because module
  code cannot write `_substrat_*` — a column would have needed a trigger clever enough to
  reset a forged value.

  **Two properties that are not the happy path, both pinned by the contract suite on both
  hosts.** A shred does not take the version with it. And a mutation that emits nothing does
  _not_ move it — that is the honest hole, since "every mutation emits a fat event" is
  enforced by review and not by `boundary-lint`. The answer is not a change here: it is that a
  declared `concurrency` must be compile-checked against the operation's declared `emits`
  (#129), which is strictly more than the column would have given — a trigger guarantees the
  column moved, never that the operation announced what it did.

  One behavioural difference from a per-row counter, documented at the seam rather than left
  to be discovered: **any** event about the entity moves the version, including one that
  changed nothing the caller read. A precondition built on this is conservative — it can
  refuse a write that would have been safe, and cannot admit one that would not.

  The index (`_substrat_outbox (entity_type, entity_id, id)`, `id` last so SQLite walks to the
  end of the matched range instead of aggregating over it) lands in both adapters' spine DDL,
  which is all `IF NOT EXISTS` and re-applied on every cold start — so existing scopes pick it
  up with no migration and no backfill. The outbox had no index at all before this; it was
  only ever read in drain order, which is its primary key.

- 6d71731: The host parses a declared operation input, so no handler has to

  `OperationShape.input` described itself as _"the SAME Zod object the handler parses"_. Across the
  fleet it mostly was not. Of ~85 declared inputs, 40 were parsed; `demos/rally` declared 32 and
  parsed 2; `demos/shop` declared 14 and parsed none. The declaration was true about the _shape_ —
  the compiler holds `idFrom` and `entityIdFrom` to it — and false about the parsing, which is the
  half that refuses a malformed call (#893).

  **A lint rule was the other candidate and is strictly weaker.** It can ask only whether _some_
  `.parse` appears in a handler body, never whether it is the declared schema, at the boundary,
  before the first read of a field. And it cannot be satisfied at all where the schema is declared
  inline — `demos/callout`, `demos/handlebar` and `demos/todo` declare 25 inputs as
  `input: z.object({…})` with no identifier a handler could name, and the reference implementation
  is one of them.

  So the host parses instead, from the declaration that already produces the manifest, the routes
  and the OpenAPI document:

  ```ts
  export const bookingModule: ModuleRegistration = {
    manifest: bookingManifest,
    operations: OPERATIONS,
    operationInputs: operationInputsOf(bookingOperations),
  };
  ```

  `operationInputsOf` derives name → schema; `ModuleRegistration.operationInputs` carries it; both
  adapters parse before the guards and the handler, outside the transaction. Every path in is
  covered — HTTP, a scenario test, a seed, a schedule — which is why this is not at the HTTP mount:
  parsing there alone would have left the demos' own suites exercising the one route the fix did not
  cover. `mountOperations` already made this argument for the page trio, in those words, and it is
  the argument here.

  A schema declared for an operation the module does not bind is refused at registration: a schema
  on nothing enforces nothing while reading as coverage.

  **Adopted by the four packages #893 named** — `engines/booking`, `demos/rally`, `demos/shop`,
  `demos/meridian`. The rest of the fleet is unchanged and still hand-parses or does not;
  `inputParseContractSuite` is what makes the guarantee portable once they adopt.

  ## Three things the change turned up, none of them predicted

  **1. A paged read invoked in process was handed `undefined`.** `ImplInput` types a paged
  handler's input as `… & PagedInput` with no undefined arm, because the platform supplies the page
  _"whether it declared one or not"_ — and over HTTP that was already true. In process it was not:
  `invoke('booking/list')` with no argument is the ordinary way a test or another operation reads a
  list. The empty page is now materialised in the derived schema rather than each paged handler
  learning to survive `undefined`. A required filter still fails, against `{}` and with a message
  naming the field.

  **2. `entityCheckConformanceSuite` read its fixture at collect time.** The extras a case is driven
  with were spread in the `describe` body, before `beforeAll`. A fixture entry holding a value that
  does not exist yet — rally's spare member, created in `beforeAll` and written into the object the
  kit was handed, which is the documented way to supply an id the harness must make first —
  captured the empty placeholder instead. Nothing said so: case 1 only asserts "was not denied",
  and case 2's permission answer arrived before anything looked at the field. Read per case now.

  **3. Two fixtures had never been valid.** `booking/join`'s conformance `partyRef` was 27
  characters where the declared `dataSubjectId` wants a 26-character ULID, and `demos/shop`'s
  scenario §8 reached an elapsed hold by asking for `holdSeconds: 0` — which the declared input has
  always forbidden (`.positive()`), and which is the exact thing the house rule names instead of
  `manualClock`. §8 now runs on a clock it advances, the way its own sibling `hold-expiry.test.ts`
  already did while criticising it.

  All three are the same finding in different clothes: a value nobody parsed was free to be wrong.

- 1c1f23c: A read-modify-write says what it is writing over — `concurrency`, `If-Match`, and the 412

  Two people open the same record, both save, and the second write destroys the first. No
  error, no log line, and nobody notices until the data is gone. An operation that is
  read-modify-write now declares what it is writing over:

  ```ts
  'callout/update-facility': {
    input: z.object({ facilityId: z.string(), name: z.string().optional(), … }),
    concurrency: { over: 'facility', idFrom: 'facilityId' },
    emits: { entity: 'facility', entityIdFrom: 'id', type: 'callout.facility-updated', … },
    http: { method: 'PATCH', path: '/facilities/{facilityId}' },
  }
  ```

  One declaration, three consequences. Every response carries the entity's version as an
  `ETag`. An unsafe method compares the caller's `If-Match` against that version **inside the
  operation's transaction** and refuses a stale one with `precondition_failed` (412). The
  generated browser client remembers the tag a read handed back and sends it on the next
  write to that entity, so an app writes no header code.

  No new error vocabulary: `precondition_failed` → 412 has been declared in the taxonomy
  since #113, excluded from `DOCUMENTED_ERROR_CODES` precisely so it would appear when
  something could raise it. It now joins the emitted document **per operation** — on the ones
  that declared `concurrency` and nowhere else.

  **Opt-in, and not left to memory.** Most declared operations are command-shaped:
  `todo/rename-list` takes a name, not a whole entity it read and echoed back, and two
  concurrent renames do not lose an update. But the shape that _does_ lose them is visible in
  the model — one required field naming the row, every other field optional over that
  entity's own columns — and an operation of that shape with no `concurrency` is refused at
  module load, as a bare-array list output with no `paged` already is. It matches nothing in
  the fleet today, which makes now the cheapest moment it will ever be added.

  ### Three things the implementation had to get right

  **A guarded operation must emit.** An entity's version is the ULID of the last event about
  it (#901) — there is no version column. So a guarded write that announces nothing is worse
  than an unguarded one: both writers pass their `If-Match`, neither moves the version, both
  commit, and both receive a 200 with an `ETag` asserting the write was serialised.
  `concurrency.over` is compile-checked against the operation's declared `emits`, which is
  the check `entity-version.ts` asked for by name.

  **The permission answers before the precondition.** The version is snapshotted before the
  handler (its own `emit` moves it) and compared _after_ — because the permission check lives
  inside the handler, and refusing on the version first turns any guarded operation into an
  oracle: a principal with no permission on the entity sends `If-Match: *` and learns whether
  it exists, or sends a tag and learns whether it changed. Found by driving Callout's
  two-tab scenario over real HTTP as a technician, which answered 412 where it owed 403.

  **An unacknowledged precondition is refused, not assumed.** Every previous argument added
  to the coordinator↔ScopeDO RPC was safe for an old DO to ignore — dropping
  `failureEnvelope` makes it throw, which the caller handles. Dropping `ifMatch` would commit
  the write and return 200 with nothing compared. So the DO acknowledges that it evaluated
  the header, and a coordinator that sent one and sees no acknowledgement refuses the success
  rather than reporting a conditional write that was never conditional.

  ### What each package gained

  - **contracts** — `concurrency` on `OperationShape`; `assertConcurrencyMovesVersion` and
    `assertFieldBagsDeclareConcurrency` at module load; `operationConcurrencyOf`;
    `ETAG_HEADER` / `IF_MATCH_HEADER` / `CONCURRENCY_EXPOSED_HEADERS` / `etagOf` /
    `ifMatchAdmits`; `precondition_failed` carries the refused `entity` (and deliberately not
    the current version — handing it back turns the obvious client fix into a blind retry
    that overwrites whatever caused the refusal); the OpenAPI builder emits the header, the
    `ETag` and the 412 per guarded operation.
  - **kernel** — `InvokeOptions` as the third argument to `ScopeStub.invoke`: the
    request-preconditions seam #116 will add `Idempotency-Key` to, plus the reply channel the
    mount reads the tag from. `assertIfMatch`. `ModuleRegistration.operationConcurrency`.
  - **adapter-sqlite / adapter-cloudflare** — the comparison, inside the transaction, in the
    order above; the acknowledgement across the DO hop.
  - **contract-tests** — `concurrencyContractSuite`, 13 cases both adapters pass.
  - **vertical-host** — the mount reads `If-Match` on unsafe methods only (on a `GET` the
    header means a conditional read, and forwarding it would refuse a read for being stale)
    and sets `ETag`.
  - **model-emit** — a guarded method routes through a `guarded()` runtime that keys tags by
    `entityType:id`, evicts on a 412 rather than replacing (auto-retrying with the new tag
    would overwrite the change that caused the refusal), and exposes the map as
    `client.versions`. A client with no guarded operation is byte-identical to before.

  ### Callout adopts it, and adopting it found a bug

  `callout/update-facility` is the fleet's first guarded operation, with
  `callout/get-facility` beside it as the read that hands out the tag — without one, the
  guard is unreachable, since a client could only acquire a tag by writing.

  `callout/create-facility` had never emitted an event. Nothing caught it, because "every
  mutation emits a fat event" is enforced by review rather than by `boundary-lint`. The
  consequence only became visible here: a facility created by a silent write has no version
  at all, so every conditional update against it is refused forever, against a tag the caller
  was never given. It emits `callout.facility-created` now.

  Callout's conformance receipt goes from 1 narrowed check to 3, all driven.

### Patch Changes

- Updated dependencies [e401927]
- Updated dependencies [04c61c1]
- Updated dependencies [d4c66ac]
- Updated dependencies [cabd449]
- Updated dependencies [6d71731]
- Updated dependencies [1c1f23c]
- Updated dependencies [b3c362d]
  - @substrat-run/contracts@0.88.0
  - @substrat-run/kernel@0.88.0

## 0.87.0

### Patch Changes

- Updated dependencies [b2dac1e]
  - @substrat-run/contracts@0.87.0
  - @substrat-run/kernel@0.87.0

## 0.86.0

### Patch Changes

- @substrat-run/contracts@0.86.0
- @substrat-run/kernel@0.86.0

## 0.85.0

### Patch Changes

- @substrat-run/contracts@0.85.0
- @substrat-run/kernel@0.85.0

## 0.84.0

### Minor Changes

- 5b7fbc0: A list read declares its filter and sort vocabulary, and the kernel composes the walk
  behind it (#811, K-41).

  K-18 promised _"engine list APIs accept registry-declared filter/sort predicates with
  correct pagination and counts, the kernel composing the join inside the scope DB"_ and
  nothing implemented it. Twelve reads across four engines and four demos answered with whole
  tables, and `engines/*` carried ~36 hand-written `ORDER BY` clauses, none of them
  caller-selectable — so a vertical wanting a different sort had no path but to fork the
  engine, which is the signal CLAUDE.md names as the engine having drawn its line wrong.

  **`paged` is now a union of two halves, not one shape with optional fields.** Declare `over`
  and the kernel composes the `WHERE`, the `ORDER BY`, the keyset comparison, the `LIMIT` and
  the matching `COUNT` from your entity's declared columns — and provisions the indexes behind
  them, which is the reason this is kernel-layer rather than a query helper in contracts. A
  declared filter with no index is a table scan that passes every test and degrades when one
  tenant's table grows. The columns are compile-checked against the entity registry, and the
  manifest fragment the kernel indexes from is _derived_ from the operations
  (`listsDeclaredBy`), the way emitted events already are.

  ```ts
  paged: {
    over: { entity: 'workorder', sortable: ['number', 'status'], filterable: ['status'] },
    order: 'desc',
  }
  ```

  ```ts
  return mapPage(
    ctx.page<OrderRow>("workorder", { ...input, filters }),
    toWorkOrder
  );
  ```

  The kernel returns rows; the projection and any hydration stay yours. This is not a
  generated-CRUD layer — it invents no routes and no handlers. Adoption also _bounded_ three
  N+1 reads: a hydration that ran once per row in the scope now runs once per row on the page.

  **The other half is not a legacy path.** Five reads cannot be kernel-composed and say so:
  `callout/timeline` walks `_substrat_outbox` (a kernel table, not a registry entity),
  `protocol/list-templates` selects through a correlated `MAX(version)` subquery, and three
  portal reads decide visibility by a per-row proof walk. They declare `sortKey`, own their
  `WHERE`, and still page. `pageVisible` is the helper for the permission-filtered case: it
  over-fetches and advances the cursor by the last row **examined**, so rows the walk rejects
  still move it forward. Its pages may come back short, and a short page does not end the
  walk — only the absent `Link` does.

  **Every kernel-composed walk carries a tie-break.** A keyset over a non-unique column drops
  rows — `status > 'open'` excludes its own ties — so the walk runs over `(sortColumn, id)`
  and the cursor is the `|`-joined composite `pagination.ts` had already pinned with nothing
  producing one. That is also why `over.entity` is pointable-only.

  **The gate.** `defineOperations` refuses at module load an operation whose `output` is a bare
  `z.array(...)` with no `paged`. #811 asked for a `lint:model` gate; a tool has to _find_ the
  declarations, and the ones it would have missed are exactly the four engines this issue was
  filed about. At load it reaches every module, and it immediately found two unbounded reads a
  hand survey had missed.

  **The platform supplies the page.** `mountOperations` parses `limit`/`cursor`/`order`/`sort`
  with the one shared schema and merges them into the input, so the default page size and the
  `LIST_PAGE_MAX` ceiling are true of the surface rather than of the operations whose author
  remembered to restate them. An over-limit request is refused, not silently capped — a caller
  handed 200 of the 100 000 they asked for cannot tell a capped page from the end of a walk.

  **Breaking, in process only** — `minor` rather than `major` because these engines are 0.x,
  where semver puts a breaking change, and because `major` would mint 1.0.0 and claim a
  stability milestone the fleet has not declared. The break is stated here instead.

  `workorder/list`, `invoicing/list`, `protocol/list-templates` and
  `protocol/list-for-entity` now return `Page<T>` instead of `T[]`, and
  `listOrders(ctx, status?)` becomes `listOrders(ctx, page)`. Every call site is a compile
  error, which is how all twelve conversions were found. It is **not** a wire break: #829 moved
  the walk to `Link`/`X-Total-Count` headers, so a paged read's HTTP body is still the entries
  array. `getWorkOrder(ctx, orderId)` is new — added because paging exposed two verticals
  reading every row in the scope to `.find` one.

- 892d611: Module code gets a clock, and loses the wall clock (#812).

  `OperationContext` had no way to ask what time it was, so module code reached past the
  kernel for one: 95 hand-rolled `new Date()` / `Date.now()` calls across `engines/*` and
  `demos/*`, stamping rows the host could not see. Meanwhile `contracts/ids.ts` described
  the `instant` brand as "stamped kernel-side, never caller-side" — true of events, false
  of every domain row in the repo.

  `ctx.now(): Instant` is that clock, and `boundary-lint` **R6** is what keeps it the only
  one — the same class of ban as R2's `node:*`, and shipped in `@substrat-run/boundary-lint`
  so it enforces on generated and third-party verticals too.

  **It is stable for the whole invocation.** Every call within one operation returns the
  same instant, so two rows written in one transaction cannot disagree about when they were
  written, and an event carries the same instant as the row it describes. That is a promise
  about the value, not an optimisation: it is what a frozen clock rests on. Both hosts stamp
  it once when the context is built, and route `emit`'s `occurredAt` and `requestPlatform`'s
  `requested_at` through the same value.

  **The point is what becomes testable.** The host takes a `clock` (the same seam as
  `fetch`), and `manualClock` / `frozenClock` ship from the kernel. `demos/shop` has the
  worked example: its scenario suite already "covered" hold expiry by passing
  `holdSeconds: 0`, which proves an already-expired hold is swept and nothing about expiry.
  The new `test/hold-expiry.test.ts` holds a unit for its real fifteen minutes, asserts it is
  still reserved at fourteen, and gone at sixteen — with no real time elapsed.

  R6 has a reviewable `boundary-lint-allow R6` … `boundary-lint-end R6` block, because
  unlike R5's one-time handoff there is a recurring legitimate case: a timestamp a _remote_
  clock judges. The three uses in `apps/dashboard` are a GitHub App JWT's `iat`/`exp` and
  two `capturedAt` provenance stamps in host-driving code that has no operation to borrow an
  instant from.

  Timestamps are pinned to ISO 8601 text. The issue expected drift to migrate here; on
  inspection there was none in module code — every Substrat table already stores ISO text,
  and the epoch integers are Better Auth's own schema in `demos/auth-server`, which is that
  library's storage contract rather than ours. Recorded rather than migrated.

- 946dd47: A delivery refused before egress stops being captioned as the provider's refusal.

  A `connector:<provider>` dispatch crosses two authorities. On the way to the bytes it calls back
  into the VERTICAL — opening the bound attachment, invoking the return-path operation — and that
  call is checked against the connection's grants. Only once those pass does anything reach the
  provider. Both ends refuse by throwing, both landed in the same `lastError` string, and nothing
  recorded which was which.

  So the drain asked `isTerminalProviderError`, which reads a bare numeric `status` — and every
  `SubstratError` carries one from the problem catalog. A `permission denied: protocol:read` raised
  inside the vertical answered `true`, and the delivery was journaled as _"a client error the
  provider will refuse identically on retry"_. Scrive never received that request. The integration
  drawer then captioned it _"what Scrive said, in full"_, and directly above it rendered the grant
  list that did not contain `protocol:read` — both halves of the diagnosis on one screen, inches
  apart, with nothing saying one was the other's answer. The operator went to audit their Scrive
  account, pressed **Test connection** (which passes, because the credential is fine), and concluded
  the platform was broken.

  ## Terminality and attribution are different questions

  `isTerminalDispatchFailure` decides whether to retry and is deliberately blind to who refused: our
  own `validation_failed` is as final as the provider's 409, and both statuses come from the same
  structural read. `isTerminalProviderError` now answers only "may this be quoted as the provider's
  words", and one of ours never may.

  **No delivery changed its retry behaviour.** That part was never wrong, and moving it would have
  been a silent semantics change smuggled into a bug fix — a permission denial still settles terminal
  on the first attempt rather than burning a hundred drain passes. What changed is what is _said_
  about it.

  ## The attribution is a value, not a sentence

  `PlatformRequestFailure` (`origin`, `code`, `permission`) is journaled beside `lastError` in the
  scope's own spine, so no reader parses prose to learn who refused. `origin: 'unknown'` is a real
  answer — a socket that never opened is not the provider's refusal either — and NULL is a different
  fact again: nobody classified this row, rather than somebody classifying it as unattributable. The
  column is additive and nullable, so an intent settled by an older control plane reads as
  unrecorded rather than acquiring an origin nobody decided.

  ## A `ControlPlaneError` is always ours

  It is constructed in exactly one place — a call _we_ made to the vertical's `/internal` surface came
  back non-2xx — so whatever status it carries is the vertical's answer to the platform, never the
  provider's to us. This is the rule that fixes the reported failure, and it is why the correction
  lands in the control plane alone: a 403 raised by a deployment that predates this change is still
  attributed correctly, with no vertical redeploy in the path.

  The permission key is read from the structured field when it survived the hop, and recovered from
  the kernel-authored `permission denied: <key>` message when it did not — applied ONLY to a failure
  already attributed to us, so a provider echoing the phrase can never be re-read as our own refusal.
  Nothing parses prose to decide the origin.

  ## The drawer joins what it was already rendering

  A failed delivery naming a permission absent from the connection's live grants now says so where
  the failure is. When the key IS held the sentence is deliberately not written — that is a different
  bug, and guessing at it would rebuild the wall this removes. The panel-level caption no longer
  claims the provider's voice for deliveries it cannot attribute; it says less instead of guessing.

  **Permission diff:** none. No permission key, role or grant changes.

  **Migration diff:** one nullable spine column (`_substrat_platform_requests.last_failure`), added by
  the same attempt-and-tolerate `ALTER` both adapters already use for `authorization` and
  `revoked_at`. No module migration. The pending-intent read in both adapters also adopts
  `PLATFORM_REQUEST_COLUMNS`, which it had duplicated — that duplication is what the constant exists
  to prevent, and it drifted the moment a column was added.

  Closes #841 steps 1 and 2. Step 3 was declined with #726 (the repair is a reconcile, not a button)
  and step 4 shipped there as `lint:connector-grants`.

### Patch Changes

- Updated dependencies [716a9df]
- Updated dependencies [5b7fbc0]
- Updated dependencies [892d611]
- Updated dependencies [946dd47]
  - @substrat-run/contracts@0.84.0
  - @substrat-run/kernel@0.84.0

## 0.83.0

### Minor Changes

- ca3377d: A connection's grants become readable, and a connector's per-dispatch read stops being a standing one.

  Every other authority in this model is inspectable from where a vertical sits: the permission
  surface is diffed at promote, role tuples are readable from the scope, entitlements and identity
  links are projected and read back locally. A connection's grants were the exception — write-only
  from the deployment, readable only with staff access to the control plane — and they are the
  authority behind the one actor that is not a person.

  That blind spot has a cost on the record. `protocol:attach` was missing from a live Scrive
  connection for months, failing the sealed-copy landing into a `skipped` reason nobody reads, on
  a path whose whole purpose is to bring a legal signature home. It was found by a human reading a
  diff on an unrelated PR (#716). There was no read that could have surfaced it and no alarm that
  would have.

  ## The read

  `ScopeHost.connectionGrantsInScope(tenantId, scopeId)` answers from the scope's **own delivered
  tuples** — the rows the permission checker itself walks — so what it returns is what would
  actually be enforced there, including a scope whose delivery is behind the directory. The
  directory's view is a different fact and stays on `HostAdmin`. `conn.grants()` narrows it to one
  connection inside a dispatch, so a connector can assert its preconditions at the top of a
  delivery instead of meeting a missing grant as a refusal several calls later.

  Both tuple stores are read, and getting that wrong was the near-miss. A scope check consults
  tenant-level tuples too (rule-2 inheritance), and the two adapters split them differently: the
  pure adapter keeps tenant-wide grants in the directory, while a Cloudflare scope holds _projected_
  tenant tuples in its DO and _live_ ones in the control plane. Reading only the scope's own table
  reports a tenant-wide grant absent while it is being enforced — a read-back that disagrees with
  the checker is worse than none, because it is the read an operator would believe. The contract
  suite pins the agreement against real evaluation via the probe operation, not against the rows
  the query happened to select.

  ## The per-dispatch capability (#726 remedy B)

  The check site is entity-aware and the grant site is not. `attachments.open` asks
  `ctx.check(gate.read, { entityType, entityId })`; `connectionGrant.node` is `{ tenantId, scopeId }`
  with no entity leg, so a connection could only ever hold a permission scope-wide. The narrow
  question was being answered by the one model that could not answer it narrowly.

  And the read a signing connector makes is per-dispatch by nature. The event names one
  `documentAttachmentId`; `bindDocument` already refuses to bind an attachment owned by anything
  but the instance being signed; `openAttachment` takes an id rather than a search. So the
  authority becomes the delivery:

  > A connector dispatch may open attachments owned by the entity the delivered event names.

  Nothing new had to be invented to carry it — both facts were already kernel-stamped, and both
  adapters already tracked the delivery as ambient dispatch state (`causedBy`). The entity is
  **derived, never asserted by the caller**: what crosses the hosted `/internal` seam is an event
  id the serving deployment resolves against its own outbox. The platform runs the connector and
  can name any delivery; it cannot name an entity.

  There is no fallback to the permission check, on either a mismatch or an unresolvable id.
  "We could not resolve the delivery, so check the grant instead" is how a narrowing becomes a
  no-op — and a grant would re-widen exactly what this narrows, since `protocol:read` is not a
  keyhole: it also gates `protocol/get`, `list-templates` and `list-for-entity`, none of which a
  connector sending one named document reaches.

  `protocol:read` accordingly leaves the dashboard's Scrive catalog. There is no grant to hold, so
  there is none to miss.

  ## The declaration, and the gate that makes it load-bearing

  Three lists described one fact and nothing checked that they agreed: the connector declared what
  it needed in prose, the dashboard's catalog hardcoded what it would grant, and a vertical passed
  a third list with its own upsert. They did disagree — the catalog still read
  `['protocol:record-signature', 'protocol:attach']` after connector-scrive 0.9.0 shipped needing
  more, so no tenant connecting through the dashboard could be granted what the connector
  required, and that surfaced as an avtal failing to reach Scrive (#841).

  `SCRIVE_CONNECTION_GRANTS` puts the requirement where the knowledge is. `pnpm
lint:connector-grants` (new CI step) fails when no dashboard door can carry one. Standing grants
  only, deliberately: per-dispatch reads are authorized by the delivery now, so they belong in
  neither list; what remains is the return path, which runs top-level with no delivered event
  behind it. It checks a floor rather than an equality, so tightening a connector's needs never
  reds the repo on a stale extra.

  ## What did NOT get built, and why

  No grant-only write route — a button adding a missing grant without re-submitting a working
  credential. It is declined and recorded in `connections.md` §3.5.2: it would hand-patch drift a
  declaration should prevent, put the repair in a console nobody diffs, and ask a tenant to decide
  something that is the vertical's requirement rather than their choice. §3.5.1's law then holds by
  construction — there is no act to launder if there is no act.

  What replaces it is **not in this change**, and the doc says so rather than implying otherwise.
  The right repair is reconcile-to-target — compute the grant set from the declaration, then grant
  and revoke directory rows to match, exactly as `setEntitlementsHandler` already does for a managed
  tenant's entitlements — after which a missing grant is fixed by a push. Today the reconcile only
  delivers grants that ALREADY exist as directory rows (`listConnectionGrants`); it creates none. So
  an existing connection missing a standing grant is now _visible_ and still repairable only through
  the credential upsert. Closed here: the per-dispatch read needs no grant at all, a NEW connection
  gets what the connector declares, and a declaration no door can carry is a red.

  ## Three tests changed behaviour rather than breaking

  That change is the substance, so each was rewritten to pin the new rule from both sides rather
  than deleted:

  - The connector sends the bound document **holding no read grant at all** — and refuses an
    attachment the delivery does not name **while holding the key**.
  - The invariant those tests were really protecting — send NOTHING rather than the wrong paper —
    moves onto the failure that can still happen: a binding whose bytes are gone still
    dead-letters rather than substituting the attestation sheet.
  - The `/internal` seam test now asserts the delivery is carried through, because a dropped
    `eventId` would silently fall back to the grant check — which looks like it works, right up
    until the grant is the one that was removed.

### Patch Changes

- Updated dependencies [ca3377d]
  - @substrat-run/contracts@0.83.0
  - @substrat-run/kernel@0.83.0

## 0.82.0

### Patch Changes

- 75925a2: A store that cannot be minted answers with a diagnosis, and no longer costs the caller the
  reconcile (#828).

  `substrat scope provision` — the lever #825's own deploy note prescribes — began answering
  `500 {"error":"internal error"}` for every scope with a declared blob store. Three faults,
  each of which was enough on its own.

  **The R2 client was never constructed.** `createR2BlobStores` shipped with #473, was
  exported, and was covered by tests against an injected fake; nothing in the deployed
  control-plane worker ever called it. `hostFor` wired the D1 twin and stopped, so
  `provisionBlobStore` refused on every real control plane while the suite stayed green — the
  untested seam was the worker's own construction, not the client. It stayed latent until a
  vertical first declared a blob store, which is exactly what #825 was filed for. Both clients
  are now built together in one exported `platformStoreClients`, and the pairing is asserted:
  a future store substrate has to appear there or the test fails.

  **Minting is best-effort on the repair path, as it already is on promote.** #826 made
  provision mint before reconciling, unwrapped — so a mint failing for reasons unrelated to
  this scope (a credential without the permission, a client the deployment never configured,
  the store API refusing) took the whole call down, and the caller lost the owner re-grant and
  role re-projection they actually came for (#332). Each substrate is now attempted
  independently, records an ops-failure row with its stage, and rides back as `storeError` in
  the response, which `substrat scope provision` prints. The two paths finally agree about the
  same operation's failure semantics. A _new_ install keeps the fail-loud posture deliberately:
  its store is handed into the K-31 ready-gate, so proceeding without one hands back a
  half-built scope that reports success.

  **"Not configured on this host" reaches the caller.** Both store refusals are now typed
  `unavailable`, and `mapError` maps that code to 503 with the message intact — the same
  treatment `SecretBoxUnconfiguredError` gets (#603), for the same reason: a deployment fact is
  not a fault in the request, and the same request succeeds unchanged once the host is wired.
  The message names what to configure, and the platform spent four hours answering
  `internal error` to a provision while holding it.

- Updated dependencies [885ccf8]
- Updated dependencies [31ab573]
  - @substrat-run/contracts@0.82.0
  - @substrat-run/kernel@0.82.0

## 0.81.0

### Minor Changes

- 9cfb99d: Search: `searchables` becomes an index the kernel builds, and `ctx.search` reads (#827).

  `manifest.searchables` has been in the contract since the beginning and nothing read it —
  `kernel-design.md` deferred the backend decision "to first search consumer", so the
  declaration was checked, linted and inert. Every search in the repo was a client-side
  `includes` over a whole list, which is correct at forty rows and wrong at forty thousand —
  and paged reads (#811) take that fallback away, because filtering a page in the browser
  searches the first page only.

  A vertical declares what is searchable, through the same helper that already checks the
  fields against its entity registry:

  ```ts
  ...manifestEntities(calloutEntities, {
    searchables: [
      { entityType: 'customer', fields: ['name', 'number'] },
      { entityType: 'note', fields: ['body'], tokenizer: 'substring' },
    ],
  }),
  ```

  From that, the kernel derives a per-scope FTS5 index and the triggers that maintain it,
  journaled like any other migration — the version _is_ the declaration
  (`search/customer:prefix:name+number`), so a changed declaration re-runs and shows up in the
  migration diff a human reads. `ctx.search(entityType, term, { limit })` returns ids and
  ranks; the caller hydrates them through the read path it already has.

  Four decisions worth knowing:

  - **Triggers, not the event spine.** The index is correct no matter who writes the row, no
    module gains a write path, and the read is read-after-write correct — a customer created
    in one breath is findable in the next. Indexing off events would have inherited the
    "don't use search for read-after-write flows" caveat for nothing.
  - **Capped, not paged.** A relevance order has no stable sort key and therefore no honest
    cursor; the result set is capped and the caller narrows the term. Ordered paging stays
    what a declared sort on a list read is for.
  - **Two tokenizers, declared per entity.** `prefix` (unicode61 + prefix index) by default;
    `substring` (trigram) opt-in, matching inside a word for a larger index. Terms below the
    index's floor are refused rather than answered by a scan.
  - **The index never enters a dump.** Export skips it and its shadow tables — they cannot be
    replayed, and D1's own exporter refuses a database that merely contains an fts5 table —
    and import rebuilds it from the content tables it loaded. A fork searches immediately,
    with its triggers intact.

  `OperationContext` gains `search`, and both hosts implement it against the shared contract
  suite. `splitSqlStatements` learned that a trigger body's semicolons are not top level — the
  derived DDL is the first thing in the repo to emit a trigger, and it passed on better-sqlite3
  (one `exec`, whole blob) while failing every scope on the Durable Object host.

### Patch Changes

- Updated dependencies [9cfb99d]
  - @substrat-run/contracts@0.81.0
  - @substrat-run/kernel@0.81.0

## 0.80.0

### Patch Changes

- Updated dependencies [83b0ca3]
  - @substrat-run/contracts@0.80.0
  - @substrat-run/kernel@0.80.0

## 0.79.0

### Minor Changes

- 43d67cb: The error model, phase 3: a failure crosses the ScopeDO boundary as a value, so the code
  finally survives the hop.

  Phase 2 measured what a throw actually carries across that boundary and the answer was
  "its message, and nothing else" — `name` folded into the message, every own property
  dropped. That is why `instanceof PermissionDenied` has been false in production while
  being true in every test, and why verticals match error messages with regexes.

  So a failure stops being thrown across the boundary and starts being returned across it.
  `ScopeDO.invoke` returns `{ result, platformRequests, failure? }`, where `failure` is a
  `WireFailure`: name, message, code, extensions, plain JSON. The coordinator rebuilds an
  error from it and throws THAT — the envelope is the wire's shape, never the API's, so
  every caller above `host.ts` still writes `try`/`catch` exactly as before.

  **Opt-in per call, which is what makes it deployable.** The coordinator passes
  `failureEnvelope: true`. A ScopeDO instance still running older code ignores an unknown
  trailing argument and throws exactly as it always did, which the coordinator still
  handles; and without the flag a new DO throws too, so the reverse skew cannot silently
  turn a failure into a success. There is no flag day and no window where an error reads as
  a result.

  What it deliberately does not do: the rebuilt error is a `SubstratError` wearing the
  original `name`, not an instance of the class that was thrown. Contracts cannot import
  the kernel, and reviving arbitrary classes over a wire is a capability nobody should
  want. `instanceof PermissionDenied` stays false on this path and always will — it is the
  wrong question, and every consumer in the repo asks `errorCodeOf` instead.

  Measured, not asserted: the adapter's contract suite now crosses the hop and checks that
  the message arrives verbatim, that the code and name arrive with it, and that the result
  classifies to the same status a same-isolate throw would.

  The compat path is exercised too, and that one nearly shipped untested. Every test goes
  through the coordinator, which always asks for the envelope — so the flag-absent branch
  was reached by nothing, and the argument this change rests on for deploy safety was an
  assertion about code no test ran. Three tests now call the DO directly the way an older
  coordinator would: the legacy path still rejects with its message intact, a denial is
  never handed back as a resolved result, and the envelope appears only when asked for.

  Still throwing across the hop, and so still losing their structure: `attachmentAdd`,
  `attachmentList`, `attachmentAuthorize`, `attachmentRemove`, `introspectQuery`. Same
  pattern, mechanical, much lower traffic.

### Patch Changes

- 87ec6f2: Every published package now actually ships its license text.

  `LICENSING.md` has always opened by claiming each package "ships the full text in its
  tarball." Eight of them did not: `adapter-cloudflare`, `control-plane-api`,
  `vertical-auth`, `oidc-rp`, `psl`, `boundary-lint`, `model-emit` and `create-substrat`
  declared a license in `package.json` and shipped no `LICENSE` file. npm auto-includes
  `LICENSE*` when present — none was present, so nothing was included.

  That is worth a version bump rather than a docs fix, because a tarball is where the
  claim is either true or false, and `adapter-cloudflare` is the load-bearing case: §5.7
  makes the Cloudflare adapter half of the two-adapter rule that keeps the escrow story
  literally true, and AGPL is what stops a hosted derivative of it from staying closed.
  An AGPL package distributed without its license text is the weakest possible version of
  that. The texts are the stock unmodified AGPL-3.0 and Apache-2.0, byte-identical to the
  copies already in `kernel` and `contracts`.

  No code changes.

- Updated dependencies [48ddee6]
- Updated dependencies [43d67cb]
- Updated dependencies [bb32545]
  - @substrat-run/contracts@0.79.0
  - @substrat-run/kernel@0.79.0

## 0.78.0

### Patch Changes

- Updated dependencies [d3c6d31]
  - @substrat-run/contracts@0.78.0
  - @substrat-run/kernel@0.78.0

## 0.77.0

### Patch Changes

- Updated dependencies [cbc4538]
  - @substrat-run/contracts@0.77.0
  - @substrat-run/kernel@0.77.0

## 0.76.0

### Patch Changes

- @substrat-run/contracts@0.76.0
- @substrat-run/kernel@0.76.0

## 0.75.0

### Minor Changes

- 89c2113: `ctx.atomic` — engine calls can now be sub-transactions, so catching one is safe (#770).

  A vertical composes engine in-scope functions inside ONE scope transaction, and the adapter
  rolled back only when the whole handler threw. So a vertical that did the reasonable thing —
  catch a `completeWorkOrder` failure, fall back to a manual path — was sitting on the engine's
  partial writes and committed them. Those are precisely the rows the engine's invariants exist
  to protect, which makes it the one place partial state is least acceptable. The only correct
  advice was "never catch an engine error": a convention, in the one category this platform
  normally answers with a mechanism.

  ```ts
  try {
    await ctx.atomic(() => completeWorkOrder(ctx, { orderId, billable }));
  } catch {
    // the engine's rows, events, links, grants and platform intents are all gone;
    // your own writes survive, and it still commits once
  }
  ```

  **Every semantic lives in the kernel.** A scope host supplies one method — `runSub(depth, fn)`
  — and `createAtomic` owns the depth stack, the interleaving guard, the unwrapped rethrow, and
  the restore of two tallies the storage rollback cannot reach. That split is for the third
  adapter: a Postgres or Kubernetes host writes three SQL statements and inherits the rest.
  `runSub` is closure-shaped because the Durable Object primitive _is_ a closure and forbids
  `SAVEPOINT` outright — the two hosts share a contract, never an implementation.

  The subtle half is what does not roll back on its own. The K-34 `passed` accumulator lives in
  JavaScript, so a check that passed inside a discarded region would have ridden out on the next
  event — the audit spine attributing a permission check to an event whose operation threw that
  work away, with nothing raised and the event well-formed. The #458 platform-request tally
  leaked the same way and kicked a drain for intents that never survived. Both are restored now.

  Also a portability fix. "Catch an engine error and keep going" meant three different things
  across the substrates this project claims: SQLite committed the partial writes, the DO host did
  the same, and Postgres poisons the transaction outright (`25P02`) so the operation dies at the
  next statement. `ctx.atomic` gives it one meaning, and `@substrat-run/contract-tests` now ships
  `atomicContractSuite` — twelve cases both adapters pass unchanged, including the Postgres-shaped
  one (a caught _storage_ error leaves the transaction usable) that no existing suite could express.

  Design note: `docs/rfc/sub-transactions.md`.

### Patch Changes

- Updated dependencies [89c2113]
  - @substrat-run/kernel@0.75.0
  - @substrat-run/contracts@0.75.0

## 0.74.0

### Patch Changes

- Updated dependencies [f8bf35e]
  - @substrat-run/contracts@0.74.0
  - @substrat-run/kernel@0.74.0

## 0.73.0

### Patch Changes

- Updated dependencies [3b8533d]
  - @substrat-run/contracts@0.73.0
  - @substrat-run/kernel@0.73.0

## 0.72.0

### Minor Changes

- f869541: `ctx.grant` / `ctx.revoke` — an operation may narrow a permission it holds onto
  one entity.

  Every entity-narrowed grant in the fleet is made at seed time by
  `HostAdmin.grant`, a platform actor's verb. So an app where a _person_ shares
  their own record with someone had no supported mechanism: `OperationContext`
  offered `check`, `link` and `emit`, and nothing that could widen access at
  runtime. The only way to ship such a feature was a membership table consulted by
  hand in every handler — the forgotten-WHERE-clause failure this platform exists
  to remove, reintroduced one vertical at a time.

  Found by building a vertical forward from its model rather than converting one
  that already existed: the todo demo's sharing feature is unbuildable without it,
  and no existing demo could reveal the gap because all of their entity-narrowed
  access is seeded.

  Non-escalating by construction:

  - **Entity-narrowed only.** `entity` is required, so module code can never write
    a scope-wide or tenant-wide grant.
  - **Delegation, never elevation.** The caller's own decision on that entity is
    re-checked inside the verb, so an operation can only hand out what it was
    itself given.

  Transactional with the operation, like rows and events: a grant made by an
  operation that then throws never happened.

  Pinned by five contract-suite cases both adapters run — the happy path, that the
  grant reaches that entity and nothing else, the refused elevation, a control
  proving a permission the caller _does_ hold still grants, and revoke. The
  refusal case is mutation-checked: removing the guard fails it.

- 9208b4e: A signature request can carry **how a party is reached** — sealed to the
  connector, never readable in the spine (#687 item 1,
  `docs/architecture/signature-contact-carrier.md`).

  Every external signature this platform has ever sent has failed. The reason was
  not the auth level and never was: `connector-scrive` mapped each party to a role
  label — "Beställare" — and no address, so Scrive answered
  `invalid_invitation_delivery_info` and a document started with nobody to deliver
  it to. `ScriveParty.email` was declared, wired into the provider's `fields`
  array, and filled by nothing. This is its producer.

  **Why it took a design.** The obvious carrier — put the address on the event —
  is unavailable: `protocol.signatures-requested` lands in `_substrat_outbox` and
  `_substrat_platform_requests`, kernel rows a vertical may neither write nor
  erase, so anything a hosted vertical emits in plaintext stays plaintext in copies
  it cannot reach. The next obvious one — seal it under the per-subject keys — is
  impossible rather than merely awkward: those keys live in the directory, and a
  sandbox-clean vertical is architecturally on the far side of that boundary
  (§2 of the design derives it). And reading the contact back at egress deadlocks,
  because a connector runs _inside_ the scope's dispatch and re-entering the scope
  actor wedges it.

  What works is the gap in the middle: a scope may never hold a _secret_ key, and
  nothing says that about a _public_ one.

  - **`sealTo` / `openSealed` in the kernel** — the asymmetric sibling of
    `SecretBox`: ECDH P-256 → AES-256-GCM, a fresh ephemeral keypair per seal, and
    an envelope that is a `SealedSecret` so it carries `keyId`. A cell that cannot
    name its key can only ever have one, and every ciphertext already written
    becomes ambiguous the day a second exists. Rotation is deferred; the envelope
    that permits it is not.
  - **A keypair per connection.** The private half is sealed under the host
    `SecretBox` beside the credential and stored **keyId-indexed from day one**,
    even holding one member — widening a column into a set later is a migration
    against live connections. Minted on first ask, so a connection older than this
    feature acquires one by being asked rather than by being reconnected.
  - **The public half is projected into the scope**, on the channel that already
    carries entitlements, identity links and connection grants — not
    `configureInstance`, because a key in the config bag becomes a key in a
    settings form.
  - **`ctx.sealToConnection(provider, plaintext)`** — awaited _before_ `ctx.emit`,
    so `emit` stays synchronous and D-28 is untouched. **Fails closed and legibly**
    when no key has reached the scope: emitting a request with its addresses
    silently dropped is the invisible failure this exists to end.
  - **`conn.unseal(cell)`** at egress, on the connection for the same reason
    `fetch` and `openAttachment` are — key material never crosses into connector
    code.

  `engine-protocol` gains `partyContact { email?, mobile? }` on
  `signatureRequestParty` and migration `0005-party-contact`, which stores **only
  the ciphertext**. There is no plaintext column to clear later and no erasure
  story to write: the address is unreadable to the spine, to its backups and to
  `sealDump`'s output, because the key that opens it is in the directory.
  `piiClass` therefore stays `'none'` — see the migration's own note for why
  `'pseudonymous'` would be actively wrong rather than more honest.

  **No `personalNumber` field, and its absence is the decision.** #687 measured the
  premise and it is false: what a provider validates is that a BankID party _has_
  the field, not that it holds a value. An optional PII field on an engine surface
  is a carrier that exists.

  Two invariants ship with the carrier, both in `requestSignatures`, both refusing
  before anything freezes:

  - **A party that will be invited must be reachable.** Otherwise the provider
    refuses after the instance has already frozen, leaving an avtal that looks sent
    for signature and is not.
  - **A set with no counterparty is refused.** "The declared primary, else the
    FIRST" is a total function, so a one-party request never failed here — it
    failed at the provider, where that party had been made the _author_, and an
    author is never invited. In production that party was the customer.

  Verified against the Scrive **testbed**, not only the mock: a party carrying an
  address no longer draws `invalid_invitation_delivery_info` at either auth level,
  and a document with one starts and reaches `pending`. The connector tolerates an
  absent contact in both skew directions — an older engine sends none, an older
  connector strips the field — so neither combination is worse than today, which is
  that nothing works.

### Patch Changes

- Updated dependencies [f869541]
- Updated dependencies [f869541]
- Updated dependencies [19fb697]
- Updated dependencies [f869541]
- Updated dependencies [717600e]
- Updated dependencies [46b1cac]
- Updated dependencies [9208b4e]
  - @substrat-run/kernel@0.72.0
  - @substrat-run/contracts@0.72.0

## 0.71.0

### Patch Changes

- Updated dependencies [ce44df8]
- Updated dependencies [ce44df8]
  - @substrat-run/contracts@0.71.0
  - @substrat-run/kernel@0.71.0

## 0.70.0

### Patch Changes

- Updated dependencies [9bb7975]
  - @substrat-run/contracts@0.70.0
  - @substrat-run/kernel@0.70.0

## 0.69.0

### Patch Changes

- Updated dependencies [17a82ec]
  - @substrat-run/contracts@0.69.0
  - @substrat-run/kernel@0.69.0

## 0.68.0

### Minor Changes

- 4eb532b: The signatory is sent the contract, not an attestation sheet (#711).

  `connector-scrive`'s `create` rendered its own document unconditionally: one page
  naming the template, the parties and the content hash. Honest paper for a
  hash-attestation model, and the wrong paper for a contract — what landed in a
  counterparty's inbox was a list of identifiers, and they were asked to sign it
  with BankID. There was no way for a caller to supply the real one.

  **The seam.** A vertical uploads its rendered document onto the protocol instance
  and names it when binding; the freeze event carries the id; the connector opens it
  and sends those bytes:

  ```ts
  const doc = await attachments.upload({ entity: { entityType: 'protocol', entityId }, … });
  await scope.invoke('protocol/bind-document', { instanceId, contentRef, contentHash,
                                                 documentAttachmentId: doc.id });
  ```

  Bind nothing and today's sheet goes out unchanged, byte for byte — a vertical that
  renders nothing keeps working with no change.

  **By id, never by search.** The return path lands the sealed _signed_ copy on the
  same instance, so a connector that picked "the document on this instance" could
  mail a counterparty their own signed contract to sign again. Naming an id makes
  that unrepresentable rather than merely unlikely, and removes the only real design
  question the issue raised.

  **What the platform was actually missing.** The attachment store has existed since
  #473 and this connector already wrote through it on the return path — but the
  outbound leg needed a read that did not exist, in two different ways:

  - on `adapter-sqlite` a connector runs INSIDE the scope's actor task
    (`dispatchExecutors` is called from within `enqueue`), and every verb of the
    ordinary attachment surface re-enqueues on that actor — so reading from a
    dispatch wedged the scope, silently, forever. `dispatchConnector` does _not_
    enqueue, so a naive implementation works on the routed path and hangs under
    `invoke`/`drainDue`. Pinned in `adapter-sqlite/test/connector-reads.test.ts`.

    The adapter is therefore _told_ which case it is in rather than assuming the
    worse one. Building the read reentrant everywhere would work, and would quietly
    drop the platform-dispatch path out of K-6 serialization: a read on the same
    SQLite connection while another task holds a transaction open sees that task's
    uncommitted rows. There is a test in which the actor is deliberately busy and
    the read must wait for it — that wait is the serialization, made visible.

  - on the hosted Cloudflare path only `upload` crossed the `/internal` connector
    seam, so the control plane held the credential while the vertical held the bytes.

  New in the kernel: **`ScopedConnectorConnection`** — what `ctx.connection(provider)`
  returns inside a dispatch — with **`openAttachment(id)`**: reads only, by id only,
  gated by the target's `readPermission` against that connection's own grants.

  It hangs off the connection rather than the context deliberately, and the first cut
  of this change got it wrong in a way worth recording. Authorizing the read against
  an ambient "the provider this connector is registered under" is a _second name_ for
  the credential the handler already holds, and two names for one fact is how they come
  to disagree: `registerScriveConnector({ id: 'scrive-eu' })` opens its credential as
  `'scrive'` and would have read as `'scrive-eu'` — the egress half kept working while
  every contract's document half failed with `no live 'scrive-eu' connection`. Handing
  the door to whoever holds the credential makes that unrepresentable, and removes the
  ambient-provider plumbing (and a `dispatchConnector` option) entirely. A connection
  reopened _outside_ a dispatch — a credential probe, a poll driver — has no scope to
  read from and stays a plain `ConnectorConnection`, so the type says which is which
  instead of handing out a method that would have to throw.

  `ConnectorDelegation` gains `openAttachment`, backed by
  `GET /internal/connector-attachment/:id` (raw bytes, record in a header — a contract
  is megabytes and base64 in JSON would inflate it for nothing).

  `engine-protocol` gains migration `0004-bound-document` and an optional
  `documentAttachmentId` on `bindDocument`, carried additively onto
  `protocol.content-bound` (with the kernel's own `sha256`), `protocol.signatures-requested`
  and `protocol.signed`. `bindDocument` refuses an attachment that is not on the
  instance being bound — the reconciliation belongs where the document and the hash
  are first named together.

  **Permission diff.** A connection now needs `protocol:read` to send the vertical's
  document. Meridian's `connectScrive` grants it, and also `protocol:attach`, which
  was missing — the sealed-copy landing has been failing there and reporting itself
  as a `skipped` reason rather than an error, so nobody was told.

  **Not a silent fallback.** A named-but-unreadable document is a hard failure. Once
  a vertical has said which bytes its signatory must see, substituting other paper is
  quieter than a refusal and worse, because a document still goes out and someone
  still signs it. The dispatch dead-letters; the ledger row is written only after
  `start`, so the retry after the fix sends the right document.

  `engine-test-kit` gains an opt-in `attachments` option — an engine's declared
  `attachmentTargets` could not be exercised there at all before, because the
  harness's scope had no vertical and so no blob store.

### Patch Changes

- Updated dependencies [60789c8]
- Updated dependencies [aaf41b8]
- Updated dependencies [a05cd4d]
- Updated dependencies [b9dbda9]
- Updated dependencies [4eb532b]
  - @substrat-run/contracts@0.68.0
  - @substrat-run/kernel@0.68.0

## 0.67.0

### Patch Changes

- Updated dependencies [5601fa9]
- Updated dependencies [81a8c62]
- Updated dependencies [746a885]
- Updated dependencies [ee95fd6]
  - @substrat-run/contracts@0.67.0
  - @substrat-run/kernel@0.67.0

## 0.66.0

### Patch Changes

- 954668b: Install grants an entitlement key the manifest can actually match, and a denied operation names both sides of the gap.

  **The fallback emitted an illegal key.** `installEntitlements` derives from the
  vertical's slug when nothing is declared — but a builder-pushed vertical's
  registry slug is workspace-prefixed (`t-0wv2mwk4j5/crm-eff`), while
  `manifest.entitlementKey` is `/^[a-z0-9-]+$/`. A slash is not a legal key, so
  the fallback produced a value the thing it claims to derive from can never
  equal: for a pushed vertical the granted and required keys could not agree, by
  construction. The gate reads `manifest.entitlementKey` directly, so every gated
  operation denied. The fallback now takes the slug's bare last segment, which
  repairs already-pushed verticals on their next install without a re-push.

  The mismatch was invisible until it wasn't. An un-projected scope trusts
  upstream; the flip to strict enforcement is one-way and fires on the _first_
  projection carrying entitlements — a fan-out, a reconcile, a re-provision. So a
  bad key planted at install detonates arbitrarily later, triggered by something
  unrelated to installing. That is what made the 2026-08-15 Egeryds prod lockout
  read as a sudden platform failure rather than a four-month-old typo.

  **The denial now names required AND held keys**, expired ones marked, via a
  shared `entitlementDenial()` in the kernel so the three gates (coordinator,
  scope DO, SQLite adapter) cannot word it differently. Required-alone reads as
  "buy the SKU" and sends an operator shopping; the Egeryds tenant _held_ four
  keys, just under names the manifest could never match, and required-vs-held
  shows that near-miss at a glance. Marking expiry separates "you had it, it
  lapsed" from "you never had it" — different fixes. The extra read happens only
  on the failure path; the hot path is unchanged.

  Not changed: a required key going ungranted still does not fail the install. A
  composed engine's key being absent is a legitimate SKU gate — a tenant on
  workorder but not absence is a valid state — and the platform cannot tell that
  apart from the vertical's own key being missing.

  A vertical whose `entitlementKey` diverges from its slug must still declare
  `substrat.entitlements` in package.json; the manifest never reaches the control
  plane, so no derivation can guess it. That escape hatch is now documented in
  marketplace-publish.md, along with the fact that every engine a vertical
  composes adds a key.

- Updated dependencies [954668b]
  - @substrat-run/kernel@0.66.0
  - @substrat-run/contracts@0.66.0

## 0.65.0

### Patch Changes

- Updated dependencies [daae585]
  - @substrat-run/contracts@0.65.0
  - @substrat-run/kernel@0.65.0

## 0.64.0

### Minor Changes

- c19e371: fix: a connector failure is readable, and a refused request is no longer retried for two days

  The console's card for a broken Scrive connection said, in full: `Error · scrive · Last error 7m
ago: HTTP 409 from scrive`. The real message was nine words longer and contained the whole
  answer — `Authentication to sign for participant #1 requires valid personal number field`. It
  was journaled correctly by `settlePlatformRequest` and retained; it was simply not reachable
  from anywhere a builder would look. Getting at it meant the read-only SQL console with system
  tables toggled on, or a break-glass `scope pull --full`.

  It cost a production tenant a fortnight. Three signature requests, none of which ever reached a
  counterparty: two `failed` after **100 attempts over two days**, one still `pending` at 78 and
  counting — all on the same permanent client error. The contracts sat in `pending_signature`
  throughout, and the app had nothing to tell the user.

  - **The intent journal is readable.** `_substrat_platform_requests` had one reader,
    `listPlatformRequests`, which returns only `pending` rows — so a _settled_ intent, the only
    kind that holds an answer, was invisible by construction. Its complement,
    `ScopeHost.listPlatformRequestHistory` (`kind` / `status` / `limit`, newest first), is served
    through the vertical's `/internal` surface and the control plane's new
    `GET /tenants/:t/scopes/:s/intents`, and rendered in the dashboard's integration detail as
    "Delivery attempts": id, status, attempts, timings, what was sent, and `lastError`
    **verbatim** — truncating it would rebuild the exact wall the section exists to remove.
  - **A 4xx settles terminal on the first attempt.** `pending` means _try again_, and every throw
    got it by default: right for a provider outage, wrong for a provider's refusal. A 4xx is the
    provider telling the caller its request is wrong; attempt 101 sends the identical bytes.
    `isTerminalProviderError` classifies structurally on the error's `status`, so no host imports
    a connector's error class — and 5xx, 408, 423, 425, 429 and anything with no status stay
    retryable, because a failure you cannot classify must never be settled terminally. Two days of
    silent retries becomes one settled row with the provider's own sentence on it.
  - **A terminal settle is visible to an operator.** It now lands an ops-failure row
    (`stage: 'terminal'`), the same treatment the attempt ceiling already had. A give-up and a
    refusal end the same way — nobody is coming back to the intent — so they deserve the same
    headline.
  - **A vertical can read the outcome of its own intents.** `ctx.platformRequests(filter)` is the
    read half of `ctx.requestPlatform`, which had none: an app could ask the platform to do
    something and then had no supported way to learn whether it happened. This is what lets a
    contract screen say the signing request never left, instead of showing a document that appears
    to be out for signature and is not. Read-only by construction — the kernel owns every write to
    that table.

  `ScopeHost` gained `listPlatformRequestHistory` and `OperationContext` gained
  `platformRequests`; both in-tree adapters implement them and the contract-test suite holds them.
  The 409 itself is a connector/engine gap, filed separately.

### Patch Changes

- Updated dependencies [c19e371]
  - @substrat-run/contracts@0.64.0
  - @substrat-run/kernel@0.64.0

## 0.63.0

### Minor Changes

- 5e71e1c: fix: a plane with no seal key says so (503), instead of a bare 500 on every connect

  Saving a Scrive credential against the deployed control plane returned `500` with no usable
  detail. The cause was one line of deployment configuration: `SECRET_BOX_KEY` was unset, so the
  host fell back to the unconfigured `SecretBox` and the connection store refused to write. The
  refusal was **correct** — storing a credential unsealed is not an option — but it threw a plain
  `Error`, which no seam recognised, so it collapsed into the generic 500 handler. The operator
  saw what looked like a bug in the credential or the relay; only a worker tail (or `wrangler
secret list`) revealed a fact the process knew at boot.

  - **The relay asks first.** `HostAdmin.canStoreSecrets` reports whether the host was built with
    a box, and `relayConnectionUpsert` refuses up front with a `503` naming the missing key.
    Ahead of the pre-flight probe deliberately: a host that can never keep the answer has no
    business spending an outbound call to learn it, or handing the plaintext to the provider on
    the way.
  - **`503`, not `4xx`.** The request was well-formed and nothing about it needs correcting — it
    is the deployment that is incapable. It is also not a silent one: the refusal lands an
    ops-failure row like every other platform 5xx, so it is visible in the console rather than
    only on the screen of whoever tried to connect.
  - **Typed, so the other consumers are covered too.** The box now throws
    `SecretBoxUnconfiguredError`, and the control-plane's error boundary maps it to the same 503.
    That reaches every path a misconfigured deployment can hit — rotation, subject keys, a dump
    seal — not just the one the incident happened to come through. It is the first case of the
    typed-error fix that `mapError`'s own header has called the durable answer to matching on
    message text.
  - **The connect dialog says which thing is wrong.** A 503 now reads "this deployment can't store
    credentials right now — nothing was saved, and nothing was sent to Scrive", kept distinct from
    the provider refusing a key. A correct credential is never presented as the thing to fix.

  `HostAdmin` gained a required `canStoreSecrets`; both in-tree adapters answer it from the box
  they were constructed with.

### Patch Changes

- Updated dependencies [5e71e1c]
  - @substrat-run/kernel@0.63.0
  - @substrat-run/contracts@0.63.0

## 0.62.0

### Patch Changes

- Updated dependencies [39807d7]
  - @substrat-run/contracts@0.62.0
  - @substrat-run/kernel@0.62.0

## 0.61.0

### Patch Changes

- Updated dependencies [ee491fc]
  - @substrat-run/contracts@0.61.0
  - @substrat-run/kernel@0.61.0

## 0.60.0

### Minor Changes

- 3ee5903: feat: outbound network policy for hosted verticals — a declared per-version allowlist, enforced at the egress worker and metered on every verdict (D-46, closes #303)

  Egress from a hosted worker runs under the platform's Cloudflare account — an
  SSRF/exfiltration and cost/abuse surface — yet every dispatched `fetch()` passed
  through the egress worker (#442) untouched, and self-serve-deploy.md §6.3 left
  the policy an explicit open question. Answered: **allowlist and metered**, with
  the allowlist being the vertical's own declaration, reviewed at the admit
  checkpoint like the permission surface.

  - **Declaration** (`contracts`): `substrat.outbound` in the vertical's
    package.json — exact lowercase hostnames plus `*.`-wildcards (any subdomain
    depth, never the apex); `outboundHost` schema, `matchesOutboundHost` matcher
    (one implementation for every seam that asks), `outbound` on the deploy
    manifest, and the list lifted onto the version record so a list view never
    parses whole manifests.
  - **CLI**: carries the declaration on push and preview, and **always** sends it
    — `[]` when undeclared, because no direct third-party egress is the correct
    default (connectors run platform-side, mail rides the `emailSender` relay,
    cross-vertical calls ride the router).
  - **Resolution** (both adapters): `readHostname`/`resolveHostname` join the
    declared list of _the version whose code the dispatch runs_ — the serving
    version when the stable serving script wins, the bound version on the
    per-version fallback — as `RouteTarget.outboundHosts`, via `json_extract` so
    the hot path stays one directory read.
  - **Router**: passes `{ slug, tenant, hosts }` as the `OUTBOUND_POLICY` outbound
    dispatch parameter (`dispatch_namespaces[].outbound.parameters`).
  - **Egress worker**: platform hosts keep looping through the router (K-27),
    declared hosts pass untouched, anything else is a 403 whose body names the
    host and says what to declare. A pre-#303 version resolves `hosts: null` and
    passes through unenforced until its next push — least privilege arrives
    version by version, never as a fleet outage. Every verdict
    (`platform`/`allowed`/`unenforced`/`refused`) writes one Analytics Engine
    datapoint (`substrat_egress`, index = slug; D-30 meter-don't-bill), so the
    unenforced tail and any refusal spike are charts, not guesses.
  - **Console**: the version table renders the declared surface beside the Admit
    button — `none`, the host list, or `undeclared (unenforced)`.

  Honest limit, published with the mechanism (self-serve-deploy.md §4.2):
  Cloudflare outbound workers do not intercept Durable-Object-originated
  subrequests, so DO-context fetches bypass enforcement today — worker-context
  egress is what is policed, and the declared list remains the reviewed contract
  for all of it. Attaching an outbound worker does disable raw TCP `connect()`
  for every dispatched script.

### Patch Changes

- Updated dependencies [92e9e03]
- Updated dependencies [3ee5903]
  - @substrat-run/contracts@0.60.0
  - @substrat-run/kernel@0.60.0

## 0.59.0

### Patch Changes

- @substrat-run/contracts@0.59.0
- @substrat-run/kernel@0.59.0

## 0.58.0

### Minor Changes

- daab0d5: feat(control-plane): the connection relay — a tenant admin connects a provider from the vertical's own UI

  `POST /internal/connections/upsert` (connections.md §3.5.2), mirroring the email relay
  (#303): a hosted CP-less vertical permission-checks the act with its own `ctx.check`,
  returns the pasted credential as a harness-side effect, and the harness POSTs it to the
  control plane, which re-derives the vertical from its own scope record (the shared
  `PLATFORM_SECRET` never says which vertical), seals the secret with the platform's
  `SecretBox`, and applies any requested `grantToConnection` grants on the calling scope.
  Upserts are keyed (tenant, vertical, provider, externalAccountRef): a live connection is
  rotated **in place**, so the connection id — and every grant tuple keyed on it — survives
  rotation, making credential rotation self-serve. Attribution follows §3.5.1 on both paths:
  `createdBy` on create, and a new additive `opts.rotatedBy` on
  `HostAdmin.updateConnectionSecret` that lands in the audit metadata on rotate — the tenant
  principal, never laundered into the platform actor. New contracts:
  `connectionRelayRequest` / `connectionRelayResult`; new export
  `relayConnectionUpsert` from `@substrat-run/control-plane-api`.

- 778f48a: Connection grants now reach scopes provisioned after the grant (#592). `grantToConnection` records each grant directory-side alongside the enforcement tuple (`_substrat_connection_grants`, tombstoned by `revokeConnection`'s cascade, readable via `HostAdmin.listConnectionGrants` and `GET /tenants/:tenantId/connection-grants`), and provision/reconcile gather those rows and deliver them per scope — the same authoritative channel as entitlements (#310) and identity links (#406) — so the connector return path works on every install without a human replaying grants, and a revoked connection's grants stop being delivered.

### Patch Changes

- Updated dependencies [daab0d5]
- Updated dependencies [778f48a]
  - @substrat-run/contracts@0.58.0
  - @substrat-run/kernel@0.58.0

## 0.57.1

### Patch Changes

- @substrat-run/contracts@0.57.1
- @substrat-run/kernel@0.57.1

## 0.57.0

### Patch Changes

- Updated dependencies [c9911ea]
  - @substrat-run/contracts@0.57.0
  - @substrat-run/kernel@0.57.0

## 0.56.0

### Minor Changes

- 4eb90ca: feat: outbound connector dispatch rides platform-requests — a CP-less vertical's connector runs end to end (#574 phase 3, closes #574)

  Phases 1 and 2 gave a hosted vertical the platform-run sweep and the
  platform-terminated webhook ingress; outbound dispatch still ran nowhere — a
  connector registered on a CP-less host would throw into dead-letters, because
  the connection directory, the sealed credential, and sanctioned egress are all
  platform-side. This closes the loop:

  - **The vertical half** (`adapter-cloudflare`): on a CP-less host, `drainDue`
    routes each connector delivery onto the platform-requests surface instead of
    running the handler. A new ScopeDO verb enqueues the `connector:<provider>`
    intent (the kernel-stamped event embedded fat, `executorId` for attribution)
    and journals the delivery as routed in one atomic step, so a crash can never
    re-route or lose one; backpressure refuses before any write and the delivery
    retries on its own backoff. The inline drain reports routed deliveries
    through `onPlatformRequests`, so the response carries the router-kick header
    and dispatch latency collapses from sweep-cadence to seconds.
  - **The platform half**: `ScopeHost` gains `dispatchConnector` (both adapters)
    — execute ONE routed delivery with this host's directory, credential, and
    egress, no journal (the intent row is the journal). `control-plane-api` adds
    `connectorDispatchHandler`, which parses the routed payload, refuses an event
    whose kernel stamps disagree with the drained scope (terminal), and runs the
    connector; a throw settles `pending` and retries under the attempt ceiling.
  - **Contracts**: `connectorDispatchKind(provider)` / `connectorDispatchPayload`
    — the shared vocabulary between the routing host and the drain.
  - **Kernel**: `ConnectorOptions.provider` (defaults to the registration id) and
    `ExecutorDrainReport.routedToPlatform`.
  - **The control plane** registers `connector:scrive` in its drain-handler map,
    running the SAME `scriveConnector` closure a self-host registers — with the
    callback URL now minted as `PLATFORM_CP_URL` + `scriveCallbackPath(ref)`, so
    the capability URL terminates on the phase-2 ingress.
  - **Meridian's CF worker** registers the connector (routing needs the
    registration; the handler never runs there) and flags
    `x-substrat-platform-request` on invokes that enqueued intents.

  Self-host (node/SQLite) keeps its in-process wiring untouched; the connector
  itself does not fork.

- 1fa4bd0: feat: the connector write-back seam — the platform runs the connector pass for CP-less verticals (#574 phase 1)

  A CP-less dispatch vertical cannot run a connector: the connection directory and
  its sealed secrets live platform-side, and a pushed script must never hold them.
  This lands the approved shape's first phase — the shared control plane runs the
  connector pass FOR dispatch verticals, and the vertical opens one narrow
  write-back door:

  - `vertical-host` mounts three platform-secret-gated verbs:
    `/internal/connector-invoke` (one operation, invoked as the connection),
    `/internal/connector-attachment` (the multipart bytes leg), and
    `/internal/connector-grant` (delivery of the scope-local `connection:<id>`
    grant tuple). Authorization happens in the scope's own DO against that
    delivered tuple — the platform cannot skip the permission check.
  - `CloudflareScopeHost` gains the far-end local methods
    (`connectorInvokeLocal` / `connectorAttachmentUploadLocal` /
    `connectorGrantLocal`) and a `connectorDelegation` option for the platform
    end: with it set, `getConnectorScope().invoke`, `getConnectorAttachments()`
    upload, and scope-level `grantToConnection` ride the delegation to the
    deployment actually serving the scope instead of touching the control plane's
    own module-less scope namespace. Directory gates (live connection,
    tenant/vertical match) still run platform-side before every delegated call.
  - `VerticalClient` speaks the three verbs (`connectorInvoke`,
    `connectorUploadAttachment`, `connectorGrant`).
  - The control plane wires the delegation into its host, seals/opens connection
    credentials with a new `SECRET_BOX_KEY` secret (base64 of 32 bytes, the
    dashboard's exact convention; canonical name `CP_SECRET_BOX_KEY` in
    secrets.mjs), and registers the Scrive sweeper on its scheduled
    `runPlatformSweep` pass — the poll floor now covers hosted verticals'
    connections. `SCRIVE_BASE_URL` selects the provider environment (default:
    testbed).

  Phase 2 (webhook ingress terminating on the platform) and phase 3 (outbound
  dispatch riding platform-requests) follow.

- c1faa15: feat: every pushed version records where its code came from — git CI or a terminal

  A git-connected deploy and a `substrat push` from a terminal were
  indistinguishable on the platform: the generated deploy workflow runs the same
  CLI against the same endpoint, so the dashboard could not answer "where did the
  code this app is serving come from". Now the CLI self-reports its context with
  each push and the dashboard shows it:

  - **Contracts**: `versionOrigin` on the version record — `source: 'git' | 'cli'`
    plus `gitRepo`/`gitCommit`/`gitRef` when pushed from CI. A label, never
    authority: nothing gates on it, and a version pushed before tracking (or by an
    old CLI) reads back `null`.
  - **CLI**: `substrat push` detects the GitHub Actions runner and attaches the
    repo, commit, and branch it built from; a terminal push sends `{ source: 'cli' }`.
  - **Control plane**: the deploy route parses the field leniently — a missing or
    malformed origin must never fail a push — and both adapters store it as a
    nullable `origin_json` column on the version row.
  - **Dashboard**: an origin tag (git-branch icon + `repo@sha` linking to the
    GitHub commit, or a terminal icon + `cli`) on every version row on the
    Verticals page, in the per-app Deployments tab, and beside the app's Running
    version.

  The vertical-level `source` field is deliberately untouched: it is
  claim-at-first-push metadata, and one app legitimately receives both kinds of
  push — provenance is per version.

### Patch Changes

- Updated dependencies [4eb90ca]
- Updated dependencies [c1faa15]
  - @substrat-run/contracts@0.56.0
  - @substrat-run/kernel@0.56.0

## 0.55.0

### Patch Changes

- @substrat-run/contracts@0.55.0
- @substrat-run/kernel@0.55.0

## 0.54.0

### Minor Changes

- b387919: feat(platform): operational failures get a durable, queryable record (#559 step 3)

  A failed deploy, install, or preview restore left no durable trace — the admin log
  audits successful mutations only (by design: it answers "who changed what", and a
  failure changed nothing), so the 2026-08-08 preview-restore incident was diagnosable
  solely from a vertical script's short-retention observability logs.

  `HostAdmin` gains `recordOpsFailure` / `listOpsFailures` over a new
  `_substrat_ops_failures` directory table (both adapters, contract-tested): actor,
  operation, stage, tenant/scope/vertical, answered status, bounded message, and the
  upstream provider's trace reference (Cloudflare's `internal error; reference = <id>`)
  extracted into its own searchable column. Retention-bounded telemetry, not evidence:
  rows self-prune on write after `OPS_FAILURE_RETENTION_DAYS` (90), so the table needs
  no cron and can never grow without bound.

  The control-plane transport records from three places — the error boundary (any
  answered 5xx except 501, including a downstream vertical's 502 passthrough), the
  deploy-upload catch (both the 502 platform-failure and the 422 bad-bundle, for the
  coming builder-facing view), and the install-provision catch after its retry is
  exhausted — and serves `GET /ops-failures` (staff-only, paged, filterable by
  vertical/tenant/operation/reference, newest first).

- fa81319: feat(platform): a data subject can finally be erased, and the backups cannot un-erase them (#37)

  `piiClass: none|pseudonymous|direct` has been enforced at the type level since the contracts
  package existed: an event that could carry PII cannot be declared without a `subjectId`, and
  the Zod message says why — _"crypto-shredding must be able to key the erasure"_. The
  classification was total by construction. The erasure it keys did not exist anywhere in
  `packages/`. `demos/hr` seeds real-shaped national IDs against a comment promising a
  mechanism nobody had built.

  **The mechanism divides the way the stores divide, not the way the data does.**

  _Tier 1 is mutable, so erasing there is redaction._ `shredSubject` nulls the payload of
  every classified spine row keyed to the subject and keeps the envelope — id, type, entity,
  `occurredAt`, and the pseudonymous `subjectId`. That is master-plan §5.3 held exactly:
  _"pseudonymous keys and transaction facts remain"_. A timeline still shows that something
  happened, to what, and when. It no longer shows who, or what was said. No cryptography is
  involved and none is wanted: sealing a live payload would break the raw-SQL timeline
  projections CLAUDE.md explicitly blesses.

  _A platform-retained copy is not mutable, so erasing there is cryptographic._ A reap backup
  is full-fidelity on purpose — _"a backup that cannot restore is a false promise"_ — which is
  precisely why `UPDATE … SET payload = NULL` can never reach one. Each subject's payloads are
  now sealed under their own key on the way into a stored copy (`sealDump`, the sibling of
  `maskDump` and the opposite discipline: lossless and keyed rather than lossy and heuristic).
  Destroying that one key reaches backwards into every copy already taken, and leaves every
  other subject in the same copy restorable.

  **Where the keys live is the guarantee, not an implementation detail.** Per-subject DEKs sit
  in the **directory**, wrapped by the host `SecretBox`, never in the scope database whose rows
  they protect — master-plan.md:316, _"GDPR erasure claims are only as credible as the key
  store's independence"_. A key restored by the same dump that restores its ciphertext would
  silently reverse every erasure the restore rolled past.

  **The tombstone is what makes it an erasure rather than a delay.** A shred keeps the key row
  with the key cleared, and the sealer refuses tombstoned subjects. Without that, the next
  backup mints a fresh key and quietly undoes the erasure — a key store that forgets who was
  erased can erase them exactly once.

  **Order inside the action is fixed: redact the live spine first, destroy the key last.** Both
  halves are idempotent and a crash between them converges on retry, so the tiebreak is which
  half-done state harms the person — a run that died after redacting leaves ciphertext nobody
  can open; destroying the key first would leave their PII in the live database while the audit
  log already claimed they were erased.

  New on `HostAdmin`, implemented by **both** adapters with the crypto factored into the kernel
  (`createSubjectKeys`) so an adapter supplies three row operations and no cipher:
  `shredSubject`, `sealSubjectPayloads`, `openSubjectPayloads`. New `shredSubject` admin action,
  carrying a receipt (`eventsRedacted`, `keyDestroyed`, `tombstoned`) as its `after`. Audited in
  **both** logs — the admin log because it is a mutation, the access log because it destroys
  evidence, and an erasure is the one action where _who asked for this to disappear_ is itself
  part of the record.

  `POST /tenants/:t/scopes/:s/subjects/:id/shred` is staff-only and absent from
  `BUILDER_ROUTES`: a builder forwards the DSAR and the platform executes it, which is where
  hosting-and-certification.md §3 already draws the line (_"we provide extraction, they define
  scope"_).

  **Five limits ship as documentation, not as backlog** (kernel-design §13.1, closing open
  question 17's spine half). One subject per event, so _"erase Jens Palmgren from everywhere"_
  is still out of reach. Vertical-owned tables are untouched — `hr_employees.national_id` needs
  the `onSubjectErased` hook that is deliberately a separate issue. Copies already handed to a
  customer, and backups taken before sealing existed, are beyond reach. A PITR rewind restores
  the pre-redaction state. A directory restore can resurrect a key, and the admin log — the
  compliance witness, never swept — is what records which erasures must then be re-applied.

  The acceptance criterion is a round trip rather than a claim: back up a scope, shred one of
  its two subjects, read the same stored copy back, and watch that subject's payloads open to
  nothing while the other's restore intact.

### Patch Changes

- 6ecb3c9: feat(platform): the stored copies get a lifecycle, and only an operator can start the clock (#557)

  The backup buckets kept every copy forever: `scopes/` reap copies (#493) and `access-log/`
  NDJSON batches (#553) had no lifecycle rule — the one retention decision #36's closure left
  unmade. (`directory/` copies were never the gap; their 30-copy window has lived in
  `backupDirectoryIfDue` since #40.)

  **`pruneScopeBackups` / `pruneAccessLogBatches`** (control-plane-api) enforce an age window
  over their own prefix, in code rather than as an R2 bucket rule so the policy is visible in
  the repo and portable to any store. Both are conservative by construction: an object that
  cannot be dated is kept, and an access-log batch is dated by its **newest** row — never
  dropped while it still holds in-window rows. The CP worker's sweep runs them behind two new
  opt-in vars, `SCOPE_BACKUP_RETENTION_DAYS` and `ACCESS_LOG_RETENTION_DAYS`; unset — the
  default — deletes nothing, the same posture as the reap windows: the platform never deletes
  evidence on a schedule a human did not choose.

  **The drive-by #553 flagged:** `pruneAccessLog`'s admin-log row carried its payload in
  `before`, inverted from `adminLogEntry`'s contract (before = prior state, after = the
  applied payload). Both adapters now record `after: { pruned }`, matching `drainAccessLog`,
  and the contract suite pins the shape.

- Updated dependencies [b387919]
- Updated dependencies [fa81319]
  - @substrat-run/contracts@0.54.0
  - @substrat-run/kernel@0.54.0

## 0.53.0

### Minor Changes

- 0148b77: feat(platform): the access log drains to Tier 2, and the retention window finally closes (#36)

  `_substrat_access_log` shipped with a `drained_at` column, a `pruneAccessLog` that deletes
  only drained rows, and an honest note that neither did anything: _"Until the Tier-2 sink
  exists, the window **is** the retention."_ Nothing ever set `drained_at`, so the prune was
  a working function over an empty set and the log grew forever. This builds the missing
  half.

  **The order is the design.** `sweepAccessLog` (kernel) runs one cycle per platform sweep:
  read the oldest undrained rows → **ship** them and let the sink confirm durability → only
  **then** stamp `drained_at` → prune. Stamping before a confirmed shipment would turn one
  failed upload into permanently deleted evidence, which is the failure K-21 rejected for
  tuples. A throw anywhere leaves every row where it was; the shipment is idempotent by key
  and the stamp by its `IS NULL` guard, so a tick that dies mid-cycle retries cleanly, and a
  tick that died _between_ stamp and prune self-heals — the prune is independent of what the
  current pass shipped.

  **Tier 2 is a seam, not a vendor.** `AccessLogSink` is a kernel interface; the control
  plane binds `createR2AccessLogSink`, which writes NDJSON — one row per line — to
  `access-log/<firstId>-<lastId>.ndjson`. The key is the batch's id range, which is also its
  time range (ULIDs sort chronologically), so _"which object covers March"_ needs no
  manifest. NDJSON because a truncated object still parses to its last newline, and because
  a line format is what a SIEM, a compliance-automation platform and a human with `jq` all
  already read — #36's argument against coupling the platform's retention policy to one
  vendor's connector roadmap.

  It rides the existing directory-backup bucket rather than a binding of its own: the record
  is the platform's, not a tenant's, `access-log/` cannot collide with `directory/`, and a
  fourth bucket would be one more thing to provision for no isolation gained.

  New on `HostAdmin`, implemented by **both** adapters: `markAccessLogDrained(actor, upToId,
drainedAt)` and an `AccessLogFilter.drained` narrowing, so the drain runs over the audited
  `accessLog` seam rather than a private read path into the table. The egress is itself
  evidence — a new `drainAccessLog` admin action records how many rows left and where they
  landed, so a question about a pruned range is answerable from the permanent log and not
  only from the object store.

  **Opt-in, like every other destructive sweep.** A deployment that binds no sink drains
  nothing, prunes nothing, and its window stays unbounded — still a stated limitation, but
  now one an operator chooses by not configuring a target, matching the posture of
  `SCOPE_RETENTION_DAYS` and `TENANT_RETENTION_DAYS`. The sweep reports `accessLog: null`
  in that case rather than zeros: "ships nothing by design" and "shipped, nothing waiting"
  are different facts.

  The **admin log is untouched and still never swept.** It is the compliance witness; the two
  logs have different retention because they are different things, which is why they were
  two tables to begin with.

- 88e2efa: fix(control-plane): a push stops reading the whole fleet to warn about its own surfaces

  A `substrat push` answered `500: internal error` **after** its version had already been
  published — the bundle uploaded, the version landed admitted, and only then did the
  request die. Each CI retry burned another version label and left another admitted version
  behind for a deploy that reported failure, so a PR's three attempts produced `…-pr-30.1`,
  `.2` and `.3` and no working preview.

  The throw was in the advisory surface-drift check, which is the last thing a deploy does.
  It asked for **every hostname binding on the platform** and filtered to the pushed slug in
  JS. Two things were wrong with that, and only together do they make an outage:

  `mapHostname` read the stored cert-validation records with a bare `JSON.parse`. That column
  is the one part of a hostname row this platform does not write — it is whatever the
  Cloudflare custom-hostname API returned, stored verbatim — so an unreadable blob there is a
  `SyntaxError`, which is not a `ZodError`, which `mapError` does not recognise, which is a
  blank 500. Because the read was fleet-wide, a cert detail belonging to one tenant's custom
  domain could stop an unrelated vertical from shipping, with nothing in the response saying
  so.

  So: **narrow the query, and never throw on that column.** `listHostnames` takes a
  `verticalSlug` filter, implemented in SQL by both adapters, and the deploy path asks for the
  bindings it actually wants — the rows that answer the question are now the only rows that
  can break it. `parseValidationRecords` (kernel, shared by both adapters so neither can be
  the lenient one) degrades a malformed or wrong-shaped blob to "no records". Nothing routes
  on those records; they are a copy-this-CNAME hint, and `substrat hostnames verify` re-polls
  issuance and rewrites them.

  **And the read that was never the right shape.** "The version with this id" was spelled as
  an unpaginated `listVersions(slug)` followed by `.find()` — every version a vertical ever
  published, each carrying its stored manifest, pulled across the adapter boundary to keep
  one. That cost grows once per push and lands hardest on the paths least able to afford it:
  the deploy handler's own read-back, and the router's per-request resolution of which script
  serves a scope. New `HostAdmin.getVersion(actor, versionId, verticalSlug?)`, implemented by
  both adapters, replaces nine such call sites. The optional slug preserves what
  `.find()`-inside-one-slug's-list gave for free — a version of another vertical reads as
  absent rather than being handed back across the lineage boundary.

  The retries remain non-idempotent: a push that fails after `publishVersion` still consumes
  its version label. Left alone here because making a push resumable is a design change, not
  a fix, and it is no longer reachable by this route.

### Patch Changes

- Updated dependencies [0148b77]
- Updated dependencies [88e2efa]
  - @substrat-run/contracts@0.53.0
  - @substrat-run/kernel@0.53.0

## 0.52.0

### Patch Changes

- Updated dependencies [0e45268]
  - @substrat-run/contracts@0.52.0
  - @substrat-run/kernel@0.52.0

## 0.51.0

### Patch Changes

- @substrat-run/contracts@0.51.0
- @substrat-run/kernel@0.51.0

## 0.50.0

### Minor Changes

- fa85dd8: feat(lifecycle): a reap leaves a recoverable copy behind (#493)

  `reapScope` is the one lifecycle step with no undo — it frees a scope's Durable Object
  storage, which Cloudflare never garbage-collects on its own — and the copy that made it
  survivable was the operator's job to remember, from a different surface. It is now a
  property of the route: `POST …/scopes/:s/reap` writes a **full-fidelity dump** to a
  platform-held backup store _before any byte is wiped_, and records its address on the
  reap's admin-log entry. A store that throws aborts the reap with the scope intact,
  answered as a `502` that says the data is untouched rather than a bare 500.

  A **dump, not a snapshot fork**, deliberately: `orchestratedSnapshot` provisions the fork
  inside the vertical's own deployment and activates it, so a fork's bytes live in the very
  deployment a retirement is about to delete, and it counts as a live scope in
  `countScopesForVertical` — re-blocking the `deleteVertical` the reap was clearing. A dump
  leaves the deployment, and `POST …/restore` already loads one back.

  Full fidelity, never masked. `GET …/export` masks by default because it hands bytes to a
  _caller_; a backup goes platform→platform and is never handed out, and a masked dump
  restores a structurally-valid but factually wrong scope.

  New seam `ScopeBackupStore` (host-injected, provider-neutral like `ObservabilityReader`)
  with `createR2BackupStore` for Cloudflare R2, plus `GET/POST …/scopes/:s/backups` and
  `GET …/scopes/:s/backups/:capturedAt`. `reapScope`'s options gain `backupRef`, carried
  into the audit entry (`after.backupRef`, explicitly `null` when no copy was taken).
  `ScopeBackup` joins `scopeDump` in contracts.

  Defaults are per-act, not global: a **scope** reap backs up unless told otherwise, while a
  **tenant** reap (§4.8, partly an Art. 17 erasure path) takes no copy unless staff ask —
  silently writing an erased customer's data to a bucket would defeat the request. Asking
  for a backup where no store is configured is refused `501`, never silently skipped, so a
  control plane deployed with the bucket unbound fails loudly; a caller that does not ask
  still reaps unbacked where no store exists (self-host, embedded). Jurisdiction-pinned
  scopes are refused until a per-jurisdiction store exists (K-32) — the reap must not wipe
  what the platform may not legally copy.

- 5063d1c: feat(platform): the directory backs itself up, and the restore is rehearsed (#40)

  Every database the platform holds was protected except the one whose loss is
  unrecoverable. A scope has ~30-day Durable Object point-in-time recovery — continuous,
  per-scope, and strictly better than any daily copy, which is why scheduled per-scope
  backups are deliberately _not_ built here. The **directory** is the case PITR cannot
  answer: it is a single DO, so a bug that deletes it outright leaves nothing to rewind, and
  no scope knows its own tenancy, hostname or bound version well enough to rebuild the map
  from below. `control-plane.md` had already named the stake — _losing it is losing the
  platform, not losing a cache_ — without resolving it.

  New pair on `HostAdmin`, implemented by **both** adapters: `exportDirectory` (a
  full-fidelity row-dump of tenants, scopes, hostnames, verticals, entitlements, identities
  _and the audit spine_ — a directory restored without its history cannot say what the
  platform did before the restore) and `restoreDirectory`. The export is audited in the K-24
  access log with no tenant, because its subject is every tenant at once; the restore is a
  new `restoreDirectory` admin action, written _after_ the replace so the entry survives it
  — the first row after a restored history is the restore.

  `DirectoryBackupStore` is a sibling seam to `ScopeBackupStore` rather than a widening of
  it: a scope copy is taken at a moment and addressed by its scope, a directory copy is taken
  on a schedule and pruned to a window. `createR2DirectoryBackupStore` keys under
  `directory/`, so it can share the scope bucket or have its own. Bound as
  `DIRECTORY_BACKUPS` on the control-plane worker.

  `backupDirectoryIfDue` runs **last** in the platform sweep, after the phases that mutate
  the directory, so a copy is of a settled directory. The cadence is enforced by reading the
  newest stored copy rather than by a second trigger: the quarter-hourly cron takes **one
  copy a day**, a missed tick is caught up on the next pass (late, never never), and the
  schedule needs no durable state of its own. **Retention is 30**, matching the PITR horizon
  so the two defences expire together — and pruned only _after_ a successful capture, so a
  failed backup can never be the thing that deletes the last good copy.

  Routes (staff-only, none per-tenant): `GET/POST /directory/backups`,
  `GET /directory/backups/:capturedAt`, `POST /directory/restore`. All four answer `501`
  where no store is bound rather than an empty list — "nothing held" and "nobody is looking"
  must not read alike. A restore **replaces**, so it refuses a directory that still holds
  tenants unless the body says `overwrite: true`: the dangerous case is not a slip of the
  fingers but a replayed restore against a control plane that already recovered.

  `#40` asked for a _rehearsed_ restore, so the round trip runs in the contract suite against
  both adapters — capture, diverge, restore, then open a scope and invoke through the
  directory it just rewrote. `control-plane.md` §4.9 records RPO ≤ 24h / RTO ≤ 1h, the
  runbook, and the honest limit: the bucket lives in the platform's own Cloudflare account,
  so this survives losing the _directory_, not losing the _account_. The seam is
  provider-neutral so an off-account target is a drop-in when that is worth paying for.

### Patch Changes

- Updated dependencies [fa85dd8]
- Updated dependencies [5063d1c]
- Updated dependencies [d7d8fa9]
  - @substrat-run/contracts@0.50.0
  - @substrat-run/kernel@0.50.0

## 0.49.0

### Patch Changes

- Updated dependencies [a13c8fb]
- Updated dependencies [f11a961]
  - @substrat-run/contracts@0.49.0
  - @substrat-run/kernel@0.49.0

## 0.48.1

### Patch Changes

- f278cc6: fix(previews): route a preview to its bound version, not the prod serving script (#527)

  A preview reported success and printed a URL that then served the promoted **prod**
  build, not the version it just pushed — so a reviewer saw their change missing and
  concluded it hadn't landed. Root cause: every scope inherited the vertical's stable
  `serving_ref` at provision (#286), and routing resolves
  `COALESCE(scope.serving_ref, version.deployment_ref)`, so a preview resolved to the
  prod serving script instead of the per-version dispatch script its data was restored
  into. Preview scopes now skip that inheritance (both adapters), so routing falls through
  to the bound version's script. Reused previews created before this fix self-heal (the
  stale `serving_ref` is cleared on re-push). Defense-in-depth: `orchestratedPreview` now
  refuses to report success for a preview that would route away from its bound version.

  - @substrat-run/contracts@0.48.1
  - @substrat-run/kernel@0.48.1

## 0.48.0

### Minor Changes

- 791e4fd: Retire the `dev`/`staging` channels — a vertical has exactly ONE channel now (#509, #515,
  Tier 4). `channelName` narrows to `z.enum(['prod'])`: `prod` is the serving pointer, and the
  old `dev`/`staging` pointers were write-only (nothing ever served or read them, #509 §2). A
  non-prod environment is a _scope with data_ — a preview (`substrat preview create`) — not a
  second pointer at the same code.

  `prod` stays the wire name, so `--promote prod`, generated CI, and existing `channel_history`
  rows keep working unchanged — this is a narrowing, not a rename.

  - **Promote/history routes** refuse a non-prod channel with a `400` pointing at previews
    (`substrat preview create --tag <tag>`), instead of silently accepting a dead pointer.
  - **`listChannels`** filters to the serving channel in both adapters, so an inert `dev`/`staging`
    row a pre-retirement push may have left never reaches the now-`prod`-only parse. `channel_history`
    is untouched (audit + the PITR anchor `at`).
  - **CLI**: `substrat promote` no longer needs `--channel` (it defaults to `prod`); `--promote`
    documents `prod` only.
  - **Console (dashboard + control-plane)**: channel types, pills, and the promote picker narrow
    to `prod` — the dead dev/staging buttons were already removed in #512.

  The two human checkpoints are unchanged: the `--ack-permissions`/`--ack-migrations` gate still
  fires on the `prod` promote (the digest-change consent), and the fork-before-promote snapshot
  still runs at the bind. No migration is required — legacy dev/staging rows become inert data the
  readers now skip.

### Patch Changes

- Updated dependencies [791e4fd]
  - @substrat-run/contracts@0.48.0
  - @substrat-run/kernel@0.48.0

## 0.47.0

### Minor Changes

- 6a7b4a8: Clean-room (source-less) previews — a vertical's FIRST environment can be a throwaway
  (issue #509 ask (b), the other half of #514).

  A preview forked prod, so a brand-new vertical with no prod scope was refused
  (`no prod scope to fork — provision one first`, 409) — exactly when a throwaway environment
  is most useful. `substrat preview create --tag … --empty` now provisions an **empty** scope
  instead of forking: the module tables are migrated (co-located at provision; a dispatch
  deployment materializes the empty DO and its `ensureMigrations` creates the schema on first
  access), the version binds, and a hostname is minted.

  - **Hostname:** with no source scope to derive a URL from, a clean-room preview follows the
    platform tenant-app convention `<vertical>-<tenant>--<tag>.<base>` — the same scheme
    provisioning mints (`callout-sesamy.global.substrat.run`).
  - **GC:** a clean-room preview is a `preview` scope with no `forkedFrom`, so the reap sweep
    and `deleteSnapshot` now key off **`kind === 'preview'` OR a fork**, not fork-ness alone —
    the one sanctioned hard-delete invariant widened from "only a fork" to "a fork or a preview".
    A primary scope is still tombstone-only (archive it). This is the one semantics change here.
  - `empty` and a `sourceScopeId` are mutually exclusive (400) — the request is refused, never
    silently guessed.

  Contract-suite coverage (both adapters): `deleteSnapshot` reaps a non-fork preview, and the GC
  sweep reaps an expired one. Control-plane API: a clean-room preview provisions an empty non-fork
  scope with the tenant-app hostname and deletes like any preview.

- a90dec0: Preview lifecycle fixes — the three self-contained repairs from #509 (issue #512, Tier 1),
  turning previews into something you can actually run a workflow on. No design change to the
  channel model; that stays for #515.

  - **(a) A reused preview no longer silently dies.** `orchestratedPreview`'s reuse branch
    rebound the new version but never touched `expiresAt`, so a `--tag dev` preview CI keeps
    re-pushing to was reaped 72h after its _first_ creation regardless of activity. The GC
    deadline is now recomputed on every create — reuse included — via a new narrow
    `HostAdmin.setScopeExpiresAt` (mirroring `setScopeServingRef`; audited on both adapters).
    And `ttlHours` accepts an explicit **`null` = pinned until deliberately deleted**, so a
    long-lived preview environment is expressible at last. `substrat preview create --ttl none`
    pins; re-running a tag renews its TTL.

  - **(e) `preview create` stops claiming registry coordinates.** It auto-bumped via
    `nextVersion`, so every PR preview burned a real patch number — the disease that left holes
    in the registry. Previews now push a semver **prerelease** label (`<base>-<tag>.<n>`) via the
    new `previewVersion`: legible (it names the release it rehearses) yet free — `parseSemver` is
    anchored `^\d+\.\d+\.\d+$`, so a prerelease can neither collide with nor advance the coordinate
    the repo owns. An explicit `--version` still wins.

  - **(f) The console stops offering promote buttons that do nothing.** `dev`/`staging` are
    write-only (no reader consults them — #509 §2), so the Verticals view now offers only `prod`
    (self-serve for a private vertical, staff-gated for a listed one) and renders no dead channel
    buttons. Read-only history/pills are untouched.

- 0e48b8f: Previews survive publication — a listed vertical's builder keeps a working non-prod path
  (#509 ask (d), issue #513, Tier 2).

  Before this, the moment a vertical was published (`listed = true`) its builder had **no**
  non-prod path at all: the `dev`/`staging` promote buttons served nothing (fixed in #512),
  prod promote is staff-gated, and previews were refused outright (`403 — private verticals
only`). Even relaxing that 403 wasn't enough, because `bindScopeVersion` hard-refuses a
  non-admitted version, and a listed vertical's push lands **pending** — so the preview could
  never bind the new code.

  The fix draws the boundary where it belongs. **Admission gates code reaching an install.**
  A preview is a fork of the builder's _own_ tenant scope at a non-canonical URL, serving no
  install — the same own-tenant blast radius a private vertical already self-admits under. So:

  - **`bindScopeVersion` admits a pending version onto a `preview` scope** (both adapters), and
    keeps the refusal for every other scope kind. A serving scope still cannot bind unadmitted
    code — the marketplace install gate is intact.
  - **The preview gate no longer refuses listed verticals.** A builder is still confined to a
    vertical it owns, and a first-party vertical (no owner tenant) still has no scope of its own
    to fork.

  The working non-prod path for a listed vertical is the CLI — `substrat preview create --tag …`
  now forks the owner's prod scope and runs the pending PR code on it. (The dashboard has no
  preview surface yet; a console affordance is future work.)

  Contract-suite coverage (runs against both adapters) asserts a preview fork binds a pending
  version while a serving scope still refuses it; the control-plane API test covers the listed
  owner end-to-end plus the first-party refusal.

### Patch Changes

- Updated dependencies [6a7b4a8]
- Updated dependencies [a90dec0]
- Updated dependencies [3fcf34b]
  - @substrat-run/kernel@0.47.0
  - @substrat-run/contracts@0.47.0

## 0.46.0

### Patch Changes

- @substrat-run/contracts@0.46.0
- @substrat-run/kernel@0.46.0

## 0.45.0

### Minor Changes

- 846af24: Record tenant **provenance** so the fleet can tell an app-provisioned customer tenant
  from a first-class one. `Tenant` gains `provisionedByTenant: TenantId | null` — a FK to
  the manager's tenant, set only when a manager vertical creates the tenant via the
  `provision-tenant` platform intent (#412), and null for a direct staff create.

  The value is host-derived, never caller-supplied: `provisionTenantHandler` stamps
  `ctx.tenantId` (the manager tenant the host resolved from the provisioning scope's
  directory row — the vertical can't forge it), and the direct `POST /tenants` route forces
  it null. `createTenantInput` gains the field as **optional** (drain supplies it; staff
  create omits it), so the `HostAdmin.createTenant` signature is unchanged and every
  existing call site keeps compiling. Both adapters persist a nullable
  `provisioned_by_tenant` column (a directory schema change, not a module migration).

  This unblocks the #412 invariant-2 entitlement-ownership bound (a listed manager may only
  `set-entitlements` on tenants it provisioned) — this change records the ownership fact;
  enabling that enforcement is a separate follow-up.

### Patch Changes

- Updated dependencies [846af24]
  - @substrat-run/contracts@0.45.0
  - @substrat-run/kernel@0.45.0

## 0.44.0

### Minor Changes

- 3246681: Guard `reapScope` so a still-serving scope can never be reaped. A serving app
  always holds ≥1 bound hostname, so `reapScope` now refuses (fail closed) while
  any hostname is bound to the scope — unbind first, a visible and reversible step.

  The hole this closes: `reapScope` _assumed_ "hostnames were released at archive",
  which is true for the dashboard delete path (it unbinds) but not for a bare
  console `archiveScope` (a status flip only). An archived-but-still-bound scope
  walked straight into the irreversible wipe, taking a live app's storage with it.

  The guard is enforced in two places — the host adapter (so the contract suite
  asserts it for every adapter) and the per-scope reap route, ahead of the
  vertical's `deleteScope` where the production wipe actually happens. `HostAdmin.reapScope`
  gains an optional `{ force?: boolean }`: deliberate teardown (tenant reap §4.8,
  retention sweeps §4.4) releases every name by design and sets `force: true`; the
  interactive per-scope reap never does.

### Patch Changes

- Updated dependencies [3246681]
  - @substrat-run/kernel@0.44.0
  - @substrat-run/contracts@0.44.0

## 0.43.0

### Minor Changes

- d3c0b16: Registering a login as an employee grants it self-service (an employee can report their own time).

  Logging time goes through `time:report` **narrowed to the caller's own employee record** — a
  permission that lives in no role (an hr-admin holds `time:read`, never `time:report`). That grant
  was only ever issued by the demo seed, so on a real install `hr/create-employee` stored your
  `principalRef` but never granted anything: you'd land on "My work" yet every `hr/log-time` was
  denied. The tab was on, the grant was not.

  - **`adapter-cloudflare`** gains `CloudflareScopeHost.grantEntityLocal(scope, principal, permission,
entity)` — the CP-less, entity-narrowed sibling of `assignScopeRole`. Where a role reaches every
    entity in the scope, this reaches exactly one, writing the same
    `(principal:<id>, granted:<perm>, <type>:<id>)` tuple the local checker's entity walk reads, so a
    grant issued here resolves identically to one the control plane fanned out.
  - **Meridian** (`demos/meridian`, private): when `hr/create-employee` runs with a `principalRef`, the
    worker (and the SQLite dev server, via `host.admin.grant`) issues that principal the
    `EMPLOYEE_SELF` grants on the new record — only ever reached by a caller who already passed the
    operation's own `employee:manage` check, so no fresh authority is minted. The People screen adds a
    "This is me — link my login" affordance so an admin can register themselves as an employee and
    report their own time, leave and expenses.

### Patch Changes

- @substrat-run/contracts@0.43.0
- @substrat-run/kernel@0.43.0

## 0.42.0

### Minor Changes

- b0355b4: Connectors can land attachments; Scrive lands the sealed signed PDF (#476 step 2).

  #473 gave attachment bytes a home, but its `attachments()` surface is minted per
  `PrincipalId` — and a connector's return path acts as a _connection_, not a person,
  so it had no way to store a provider artifact (bytes cannot ride `getConnectorScope`'s
  `invoke` pipe). This adds the missing seam and the first consumer:

  - **`ScopeHost.getConnectorAttachments(connectionId, scopeId)`** — the mirror of
    `getConnectorScope` for bytes: the same `ScopeAttachments` surface, same
    (tenant, vertical, active) door, but every gate checked against the connection's
    `connection:<id>` grants, and `createdBy` attributed to the connection. Implemented
    in both adapters (the Cloudflare ScopeDO threads the connection subject through the
    attachment gate exactly as `invoke` does) and covered on each.
  - **`engine-protocol`** declares an explicit `protocol:attach` write permission on its
    `protocol` attachment target (read stays `protocol:read`). A signing connection is
    granted `protocol:attach` and nothing else — it can land the sealed PDF but not
    browse the scope's attachments. No human role holds it yet.
  - **`connector-scrive`** fetches `files/main` once the document is `closed` and every
    party is recorded, and lands it as a `customer`-visible attachment on the protocol
    instance. Marked in the dispatch ledger (`sealedAttachmentId`) so a re-poll never
    downloads or stores a second copy; a store that is not yet provisioned is reported
    and retried next poll, never allowed to undo a recorded signature.

### Patch Changes

- Updated dependencies [b0355b4]
- Updated dependencies [b0355b4]
  - @substrat-run/kernel@0.42.0
  - @substrat-run/contracts@0.42.0

## 0.41.0

### Minor Changes

- d222905: Platform blob store + attachment surface (#473): `attachmentTargets`, declared by
  the contract and every engine but implemented by nothing, now has a runtime home.

  - **A fourth store shape.** `blobStoreNeed` in `runtimeNeeds.blobStores` — the
    `tenantStoreNeed` sibling for attachment bytes: the platform mints one bucket per
    tenant (R2 on `adapter-cloudflare`, a per-tenant directory on the pure adapter), the
    builder declares no id, so it is a _need_ the platform provisions, never an `r2_bucket`
    binding the bundle carries. Seams: `ScopeHost.provisionBlobStore` / `listBlobStores`,
    a `blob_stores` ledger in both adapters, and the `createR2BlobStores` REST client.
  - **`attachmentTargets` consumed.** `ScopeHost.attachments(principal, tenant, scope)`
    gates every read by the declared target's `readPermission` and every mutation by its
    new optional `writePermission` (default: the read key) — proof path included,
    per-entity, evaluated where `ctx.check` is. The read gate no longer leaves `ctx` for a
    hand-rolled route handler.
  - **Rows in the scope, bytes in the store.** The metadata fact lands in a new
    `_substrat_attachments` table inside the scope database (so `scope pull` / restore /
    PITR carry it), transactional with an `attachment.added` / `attachment.removed` spine
    event. Bytes go straight to the per-tenant store, never through the scope's
    structured-clone invoke pipe. Keys are platform-derived (`scope/<scopeId>/att/<id>`),
    so per-scope isolation inside a per-tenant store is construction, not convention.
  - **Integrity across the split.** Bytes are SHA-256'd at upload and written once under a
    fresh ULID key, so a row can never point at bytes other than the ones it was born with;
    a PITR rewind can at worst orphan an object (GC-able), never re-point a row.
  - **Deploy path.** The WfP bindings patcher and every in-place serving upload now
    re-derive `r2_bucket` bindings from the blob-store ledger alongside the D1 tenant-store
    bindings (`blobStoreBindingName(binding, tenantId)`), so a re-deploy is structurally
    unable to drop a tenant's attachment bucket. The CLI carries `blobStores` from
    `runtimeNeeds` into the deploy manifest, admitted as a need (never a binding).

### Patch Changes

- e9c7bd0: `deleteVertical`'s bound-scope refusal no longer counts `reaped` tombstones —
  they are terminal history, and counting them made any vertical that ever had an
  install permanently undeletable. An `archived` scope (a deleted app) still
  blocks, since unarchive can restore it, but the refusal now names the actual
  remaining step ("reap or restore them first") instead of telling the caller to
  delete an app that is already gone. Contract-tested in both adapters.
- Updated dependencies [d222905]
  - @substrat-run/contracts@0.41.0
  - @substrat-run/kernel@0.41.0

## 0.40.0

### Minor Changes

- d96269e: Adapters report committed platform intents to the stub minter (#458). `getScope` accepts `ScopeStubOptions` with an `onPlatformRequests(count)` observer, fired after an invoke commits having enqueued `ctx.requestPlatform` intents — never on rollback. A vertical wires it once in its stub helper to flag responses `x-substrat-platform-request` (new kernel constant `PLATFORM_REQUEST_HEADER`), so the router kick (#381) drains provisioning in seconds without per-route hand-wiring.
- 3c77f64: Connections become multi-account per provider — the Vercel "Git namespace" shape. Live-uniqueness widens from (tenant, vertical, provider) to (tenant, vertical, provider, account), where the account leg is `COALESCE(external_account_ref, '')`, so providers that never set an account ref keep their singleton semantics while a tenant can now hold one GitHub connection per org/user. `openConnection` gains an optional `externalAccountRef` selector (omitted with several accounts live it throws rather than picking one arbitrarily), `connectionFilter` gains `externalAccountRef`, and both adapters migrate the old `_substrat_connections_live` index in place (`DROP INDEX IF EXISTS` + the new `_substrat_connections_live_account`). The dashboard's git-import flow connects additional GitHub accounts without severing the first, lists repos per selected namespace, and threads the account through branches + one-click CI setup.
- d59a515: Every list read pages the same way: the admin-log cursor convention, generalized.
  `@substrat-run/contracts` gains `pagination.ts` (`listPageQuery` — limit default 20,
  max 200 — `ListPage`, `Page<T>`, `pageOf`); every `HostAdmin.list*` takes an optional
  keyset page (unset stays unbounded for in-process callers); both adapters implement
  the keyset SQL and the contract suite proves it. **Wire change:** every control-plane
  GET list route (`/tenants`, `/scopes`, `/verticals`, `/verticals/:slug/versions`,
  `/channels`, `/channels/:channel/history`, `/hostnames`, `/roles`, `/admin-log`) now
  returns `{ entries, nextCursor }` and defaults a 20-row page — older CLI versions
  parse these as bare arrays and must upgrade; this CLI walks the cursor wherever it
  needs the complete list.
- b82d40f: `defineScopeSweeperDO` — the timer a CP-less vertical owns (#461, closing the trigger
  half). `runPlatformSweep`'s drain and schedule phases enumerate scopes via the
  control-plane directory, which a CP-less dispatch vertical does not have — so its
  declared schedules parsed, granted, and never ran. The new singleton DO keeps a roster
  of the deployment's scopes (fed by the platform through `/internal/provision` and
  `/internal/reconcile` via `noteScope`, pruned by `/internal/delete-scope` via
  `forgetScope` — forks stay off by construction, since a snapshot target is never
  provisioned) and alarm-drives each rostered scope's `drainDue` + `runDueSchedules`
  through the deployment's own host, with the same non-overlap/never-dies loop as
  `definePlatformSweeperDO`. The alarm lapses on an empty roster and re-arms on the
  next `noteScope`, so an idle deployment costs nothing. The create-substrat template
  wires it by default: a `SWEEPER` store in `substrat.runtimeNeeds`, the three route
  calls, and the kernel-line pin moves to the release that ships the sweeper.

### Patch Changes

- 3a0eaa4: Declared schedules run on a CP-less host (#461). `provisionScopeLocal` now projects each registered module's `system:<moduleId>` schedule grants (#383) into the scope's tuples, in the same atomic projection unit as the owner grant — without them the grant-is-the-switch check reported `fired: 0` forever, indistinguishable from "nothing due". And `runDueSchedules` skips the control-plane liveness read on a CP-less host, which has no directory to ask and already trusts the router-asserted (tenant, scope). `scheduleMod` is now exported from contract-tests for adapter-level CP-less coverage.
- Updated dependencies [d96269e]
- Updated dependencies [3c77f64]
- Updated dependencies [d59a515]
  - @substrat-run/kernel@0.40.0
  - @substrat-run/contracts@0.40.0

## 0.39.0

### Minor Changes

- 3cf4e3b: The provisioner capability gains its request half (#455): a manager vertical DECLARES the
  target verticals it provisions — package.json `substrat.provisions`, carried on push to
  the registry row (`vertical.provisions`, riding the refreshable install*spec bag) — and
  the console reviews the declaration like a publish request (declared-but-ungranted shows
  as \_provisioner requested*; the grant button reads _Approve provisioner_). Declaration is
  a request, never a grant: `tenantProvisioner` stays the staff-flipped flag a push cannot
  touch (contract-tested both ways). The drain's `admitManager` now distinguishes
  _undeclared_ (fix your manifest) from _declared-but-ungranted_ (awaiting staff) in its
  refusal, and — #412 invariant 4 — bounds a granted manager's `provision-tenant` to its
  declared targets, phased: a granted manager that declares nothing keeps its pre-#455
  unbounded behavior until its next push declares.

### Patch Changes

- Updated dependencies [3cf4e3b]
  - @substrat-run/contracts@0.39.0
  - @substrat-run/kernel@0.39.0

## 0.38.0

### Minor Changes

- 5afb162: The tenant-provisioner capability becomes a directory-backed staff grant (#444, #412).
  `vertical.tenantProvisioner` is a registry flag flipped by the new audited
  `setVerticalTenantProvisioner` admin action (console: Grant/Revoke provisioner, route
  `POST /verticals/:slug/tenant-provisioner`, staff-only) and read by the drain's
  `admitManager` at execution time — replacing the `TENANT_PROVISIONERS` env list, which
  was configured nowhere and would have put customer slugs in deployment config. Never set
  at registration and never touched by a re-push refresh (contract-tested): pushing code is
  never how a vertical acquires or keeps platform authority. BREAKING for
  `control-plane-api` consumers: `ManagedTenantDeps.provisioners` is gone — the grant
  lives on the registry row.

### Patch Changes

- Updated dependencies [5afb162]
  - @substrat-run/contracts@0.38.0
  - @substrat-run/kernel@0.38.0

## 0.37.1

### Patch Changes

- @substrat-run/contracts@0.37.1
- @substrat-run/kernel@0.37.1

## 0.37.0

### Patch Changes

- @substrat-run/contracts@0.37.0
- @substrat-run/kernel@0.37.0

## 0.36.1

### Patch Changes

- @substrat-run/contracts@0.36.1
- @substrat-run/kernel@0.36.1

## 0.36.0

### Patch Changes

- @substrat-run/contracts@0.36.0
- @substrat-run/kernel@0.36.0

## 0.35.0

### Patch Changes

- Updated dependencies [17eec41]
  - @substrat-run/contracts@0.35.0
  - @substrat-run/kernel@0.35.0

## 0.34.0

### Minor Changes

- ab637f0: Per-tenant relational stores go live on Cloudflare (#301 PR-2). `provisionTenantStore`
  now mints a real D1 per (tenant, vertical, binding) (`createD1TenantStores`, on the
  platform credential), records it in the directory's `tenant_stores` ledger, and the
  provision endpoint hands the K-31 callback the declared handles automatically — the
  worker reaches its tenant's store through a real `d1` binding named
  `tenantStoreBindingName(binding, tenantId)` (new in contracts), attached at provision
  via the WfP settings PATCH (`createWfpBindingsPatcher`) and re-derived from the ledger
  on every in-place serving upload so a re-deploy can never drop it. `openTenantStore`
  on the Cloudflare host is the out-of-band D1 HTTP-query reach;
  `d1TenantRelationalStore` wraps the worker-side binding in the substrate store shape.
  Contract change: `TenantRelationalStore.query/exec` are now async — D1 has no sync
  path, and PR-1's sync shape was satisfiable only by SQLite. New read:
  `HostAdmin.listTenantStores` (both adapters).

### Patch Changes

- Updated dependencies [ab637f0]
  - @substrat-run/contracts@0.34.0
  - @substrat-run/kernel@0.34.0

## 0.33.0

### Minor Changes

- 6d3429e: Identity links ride the scope-local projection (#406): the control plane stays the
  audited source of truth (`linkIdentity`/`unlinkIdentity`), and every identity write now
  fans out into the tenant's projected scopes (`_substrat_identity_links`), with CP-less
  delivery on the provision/reconcile channel entitlements already use. New surfaces:
  `HostAdmin.listIdentityLinks` (the audited per-tenant gather), the
  `projectedIdentityLink` contract shape, `identityLinks` on provision/reconcile payloads,
  and `CloudflareScopeHost.resolveIdentityLocal` — the CP-less auth adapter's
  `(provider, externalId) → principal` read against the scope's own storage, replacing
  login maps compiled into the bundle (offboarding by deploy; revocation undone by version
  rollback).

### Patch Changes

- Updated dependencies [6d3429e]
  - @substrat-run/contracts@0.33.0
  - @substrat-run/kernel@0.33.0

## 0.32.0

### Minor Changes

- 070f4dc: A vertical can schedule its own recurring work (#383)

  A vertical can now declare `schedules` in its module manifest — operations the platform
  invokes on every live scope of it, on a cadence, driven by the existing platform sweep. It
  is the seam a domain rule triggered by the passage of time (a contract that activates on its
  start date, a leave that can no longer be approved once it has already begun) had no way to
  reach: the operation was written, idempotent, and paged, but nothing woke it up on a date.

  The work is attributed honestly. Rather than the out-of-band workaround of signing in as a
  human and running under their permission — the attribution laundering #97 refused — a
  schedule runs under a **system principal**, the third caller #97 named, built the same way it
  built the connector seam:

  - a new `{ kind: 'system', id: ModuleId }` check-subject, mirror of the connection subject;
  - `ScopeHost.getSystemScope(moduleId, tenantId, scopeId)` — a door whose stub stamps
    `{ system: moduleId }` on events and resolves `system:<moduleId>` grants;
  - `HostAdmin.grantToSystem(...)` — the scheduler analogue of `grantToConnection`, projected
    from a schedule's declared `permissions` at provisioning, so `ctx.check` stays the single
    gate and the grant appears in the reviewed permission diff. Revoking it disables the
    schedule for one tenant, no special flag.

  `runPlatformSweep` gains a schedules phase (`registeredSchedules` / `runDueSchedules`) that
  enumerates each vertical's live scopes and fires due operations under bounded concurrency,
  skipping forks and any scope that does not hold the grant, recording per-scope outcomes in
  `PlatformSweepReport.schedules`. All additive: a manifest that declares no schedules, and a
  host predating the seam, behave exactly as before.

### Patch Changes

- Updated dependencies [99af6b6]
- Updated dependencies [070f4dc]
  - @substrat-run/contracts@0.32.0
  - @substrat-run/kernel@0.32.0

## 0.31.0

### Minor Changes

- 50d9260: Platform intents, Phase B1: the drain surface (read + settle).

  Adds the read/settle half of the platform-intent queue from `docs/architecture/platform-intents.md`, so
  the platform can pull a scope's pending intents and journal their outcome. `ScopeHost` gains
  `listPlatformRequests(tenantId, scopeId)` (pending intents, mapped to the `PlatformRequest`
  contract shape) and `settlePlatformRequest(tenantId, scopeId, id, { status, result, lastError })`
  (mark `done` / `failed` / `pending`-for-retry). Both are fleet-maintenance (no actor), the same
  class as `drainDue`, implemented symmetrically in both adapters (a `pendingPlatformRequests` /
  `settlePlatformRequest` DO RPC pair on the Cloudflare scope DO; direct table reads/writes on the
  SQLite adapter).

  `result` is COALESCE'd on settle, so a value written on an earlier pass (e.g. a minted sibling
  scope id for two-phase idempotency) survives an omitted one on retry. Contract-suite coverage on
  both adapters: list-pending → settle-done → drops from pending with its result recorded, and a
  transient `pending` retry preserves the two-phase result.

  No cross-deployment execution yet — the `VerticalClient` `/internal/platform-requests` transport,
  the kind→handler drain engine, `provision-sibling`, and the sweep wiring are Phase B2 (#358). The
  key constraint driving that split: the control plane can't read a vertical's scope DO directly
  (different deployments — the reason the CP sweep runs `drainRetries: false`), so B2 drains over the
  vertical's `/internal/*` HTTP surface, exactly like Data-tab introspection.

### Patch Changes

- Updated dependencies [fbf0704]
- Updated dependencies [41d01f6]
- Updated dependencies [50d9260]
- Updated dependencies [0e9eba7]
  - @substrat-run/contracts@0.31.0
  - @substrat-run/kernel@0.31.0

## 0.30.0

### Minor Changes

- 67be7c7: Platform intents, Phase A: the `ctx.requestPlatform` primitive.

  Adds the foundation from `docs/architecture/platform-intents.md` — the sandbox-clean way a vertical
  asks the platform for a privileged action (provision a sibling scope, quota, …) without an
  upward call. A vertical operation calls `ctx.requestPlatform({ kind, payload })` after its own
  permission check; the kernel durably records a typed intent in this scope's new
  `_substrat_platform_requests` spine table (atomic with the operation, stamped with the actor), and
  returns the request id. The platform will pull and execute these with `HostAdmin` authority in a
  later phase — knowing the tenant inherently because it reads that scope's own DO.

  - `OperationContext` gains `requestPlatform(input): PlatformRequestId` (kernel), implemented
    symmetrically in both adapters; `contracts` gains `platformRequestId`, `platformRequestInput` /
    `platformRequest` schemas, and the `MAX_PENDING_PLATFORM_REQUESTS` backpressure bound (the verb
    refuses once a scope holds that many pending intents).
  - **Migration checkpoint:** a new `_substrat_platform_requests` spine table is added to each
    adapter's `KERNEL_DDL` (`CREATE TABLE IF NOT EXISTS`, so it back-fills existing scopes on next
    open). No versioned module migration; it is kernel spine, flagged `system` automatically.
  - Contract-suite coverage (both adapters): the intent is enqueued as `pending` with its kind /
    payload / actor, and rolls back with its operation when the handler throws (K-4).

  No consumer yet — the drain-executor, router kick, and the Manyfold "New site" flow are later
  phases (#358).

### Patch Changes

- 91a60e2: Defer foreign keys across the restore's DROPs, not just its inserts (#348, follow-up to #339).

  #339 wrapped the INSERT phase of a scope restore in `defer_foreign_keys`, so a dump whose
  child table sorts before its parent replays cleanly. It left the opening DROP sweep outside
  the deferral.

  `DROP TABLE` performs an implicit `DELETE FROM`, so dropping a parent while a child table
  still holds rows raises `FOREIGN KEY constraint failed` before any replacement row exists.
  That bites only when the TARGET already holds data, which is why it hid behind the first
  fix: an empty scope drops cleanly, and overwriting populated data is the whole point of
  restore. In the field it made `substrat scope restore` fail against any scope already
  holding FK-related rows, with the same bare constraint error #339 was believed to have
  fixed.

  The whole drop-then-replay now runs in one transaction with `defer_foreign_keys` set before
  the first DROP, so every check lands at commit — by which point the old rows are gone and
  the new ones are in. Both adapters; they are in the same fixed version group, so both move
  together.

  The regression test creates the PARENT first and restores twice, because `sqlite_master`
  lists tables in creation order and a child-first dump drops child-first, never tripping the
  hazard. It was verified to fail with the drop-deferral removed and the insert-deferral left
  in place.

- Updated dependencies [a698959]
- Updated dependencies [67be7c7]
  - @substrat-run/contracts@0.30.0
  - @substrat-run/kernel@0.30.0

## 0.29.0

### Patch Changes

- c64bdf8: Builder-facing recovery for a scope stranded at "roles projected, zero tuples" (#332).

  A CP-less hosted scope could be left with its role definitions projected and
  `permission_source = 'local'` but no principal holding a role — so strict local
  enforcement evaluated against an empty tuple table, every login was denied, and the
  builder who owned the vertical had no lever to fix it (`/internal/provision` is gated by
  the platform's secret, which is correctly never theirs). This closes the hole with a
  prevention and a repair, and never hands a builder `PLATFORM_SECRET`.

  - **Provision is atomic now.** `applyProjection` gains an additive `scopeTuples` argument,
    and `provisionScopeLocal` writes the owner's role grant in the **same** enqueued unit as
    the enforcement flip rather than a follow-up `writeTuple` — so a drop between the two can
    no longer strand a scope. An empty-tuple **guard** refuses to switch on strict local
    enforcement when roles are projected but no live principal→role grant exists (across
    scope- and tenant-level tuples), backstopping every projection path.

  - **The vertical remembers its owner.** `@substrat-run/vertical-auth`'s IdentityDO adds a
    durable `owner_of_record` seat (set at provision, never consumed — unlike `pending_owner`,
    which the first login claims). It lives in the per-tenant IdentityDO, a different DO from
    the scope's data DO, so it survives a scope-DO storage wipe (e.g. a promote, #321).

  - **A builder can trigger the repair.** New `POST /tenants/:tenantId/scopes/:scopeId/provision`
    on the control-plane API — builder-reachable (allowlisted **and** ownership-checked: a
    builder may only reconcile a scope running a vertical its own tenant owns) — re-gathers the
    tenant's entitlements and delegates to the vertical's new `/internal/reconcile`, which
    re-sources the owner from `owner_of_record` and re-runs the idempotent provision. The CP
    holds the platform secret and makes the call on the builder's behalf; a scope with no owner
    of record refuses actionably (409) rather than pretending. Surfaced as
    `substrat scope provision <scopeId>`, authenticated with the builder's existing CP token.

  - **`scope restore` is actionable.** The CLI now surfaces the control plane's `detail` on a
    failed restore instead of collapsing it to a bare message.

  Demo verticals `meridian` and `manyfold` carry the reference `/internal/reconcile` handler.
  Console visibility of provisioning state (roles-only / unprovisioned) is a follow-up.

  - @substrat-run/contracts@0.29.0
  - @substrat-run/kernel@0.29.0

## 0.28.0

### Patch Changes

- d696b78: Builder-facing recovery for a scope stranded at "roles projected, zero tuples" (#332).

  A CP-less hosted scope could be left with its role definitions projected and
  `permission_source = 'local'` but no principal holding a role — so strict local
  enforcement evaluated against an empty tuple table, every login was denied, and the
  builder who owned the vertical had no lever to fix it (`/internal/provision` is gated by
  the platform's secret, which is correctly never theirs). This closes the hole with a
  prevention and a repair, and never hands a builder `PLATFORM_SECRET`.

  - **Provision is atomic now.** `applyProjection` gains an additive `scopeTuples` argument,
    and `provisionScopeLocal` writes the owner's role grant in the **same** enqueued unit as
    the enforcement flip rather than a follow-up `writeTuple` — so a drop between the two can
    no longer strand a scope. An empty-tuple **guard** refuses to switch on strict local
    enforcement when roles are projected but no live principal→role grant exists (across
    scope- and tenant-level tuples), backstopping every projection path.

  - **The vertical remembers its owner.** `@substrat-run/vertical-auth`'s IdentityDO adds a
    durable `owner_of_record` seat (set at provision, never consumed — unlike `pending_owner`,
    which the first login claims). It lives in the per-tenant IdentityDO, a different DO from
    the scope's data DO, so it survives a scope-DO storage wipe (e.g. a promote, #321).

  - **A builder can trigger the repair.** New `POST /tenants/:tenantId/scopes/:scopeId/provision`
    on the control-plane API — builder-reachable (allowlisted **and** ownership-checked: a
    builder may only reconcile a scope running a vertical its own tenant owns) — re-gathers the
    tenant's entitlements and delegates to the vertical's new `/internal/reconcile`, which
    re-sources the owner from `owner_of_record` and re-runs the idempotent provision. The CP
    holds the platform secret and makes the call on the builder's behalf; a scope with no owner
    of record refuses actionably (409) rather than pretending. Surfaced as
    `substrat scope provision <scopeId>`, authenticated with the builder's existing CP token.

  - **`scope restore` is actionable.** The CLI now surfaces the control plane's `detail` on a
    failed restore instead of collapsing it to a bare message.

  Demo verticals `meridian` and `manyfold` carry the reference `/internal/reconcile` handler.
  Console visibility of provisioning state (roles-only / unprovisioned) is a follow-up.

  - @substrat-run/contracts@0.28.0
  - @substrat-run/kernel@0.28.0

## 0.27.0

### Minor Changes

- 6901c16: Per-tenant relational stores as a first-class store type (#301, PR-1).

  A hosted vertical whose data model is one SQL database **per tenant** (a latency-sensitive
  multi-tenant auth/OIDC provider is the motivating case) can now declare a per-tenant
  relational store the platform provisions and hands over — distinct from a single shared D1
  (one database for every tenant) and from an own DO (one per scope). Because the platform
  mints the database per tenant and injects the id, the builder supplies **no `database_id`**:
  that is what closes the ownership gap a bundle-chosen id left open (self-serve-deploy.md §4).

  - **Vocabulary** — `tenantStoreNeed` in `runtimeNeeds.tenantStores` and a platform-minted
    `tenantStoreHandle` (`@substrat-run/contracts`). A per-tenant store is a _need_ the platform
    provisions, never a `declaredBinding`, so it never rides the §4 sandbox allowlist. The CLI
    carries `tenantStores` into the deploy manifest without emitting a static wrangler binding.
  - **The seam** — `provisionTenantStore` (platform mints, records in the directory, returns an
    opaque handle; idempotent) and `openTenantStore` (the vertical opens what it was handed and
    runs its own migrations) on `ScopeHost`, plus `ProvisionInstanceInput.tenantStores` so the
    K-31 pull-provision callback hands the handle over inside its fail-closed/idempotent/retry
    ready-gate. The handle's `ref` is opaque — a D1 `database_id` on Cloudflare, a per-tenant
    `.sqlite` file on the pure adapter.
  - **Pure adapter (real)** — `@substrat-run/adapter-sqlite` mints one separate `tstore__….sqlite`
    file per (tenant, vertical, binding), physically isolated from the scope DBs, backed by a
    new `tenant_stores` directory table (the idempotency + reap ledger). The whole path is
    exercised in dev/CI without Cloudflare.
  - **Cloudflare (stubbed)** — `@substrat-run/adapter-cloudflare` throws a clear `#301` marker
    from `provisionTenantStore`/`openTenantStore`; live D1 create/bind/HTTP-query is the tracked
    follow-up (PR-2), so nothing appears provisioned while its store does not exist.

  Additive and backward-compatible: `runtimeNeeds.tenantStores` and the manifest field default
  to empty, a `provisionTenantStore` audit action is a new enum value, and a vertical that
  predates `ProvisionInstanceInput.tenantStores` strips the unknown key.

### Patch Changes

- Updated dependencies [6901c16]
  - @substrat-run/contracts@0.27.0
  - @substrat-run/kernel@0.27.0

## 0.26.0

### Minor Changes

- 2bdd22b: Custom-hostname issuance end-to-end + registrable-suffix (PSL) enforcement (#305).

  Binding a custom domain to a surface is no longer a bare `pending` row that a human flips
  to `active` by hand. The control plane now drives Cloudflare for SaaS through the real
  lifecycle — `pending → verifying → active | failed` — and enforces the registrable-suffix
  isolation D-35 has always specified but never checked in code.

  - **A `CustomHostnameProvisioner` seam** (`packages/control-plane-api/src/custom-hostnames.ts`)
    wraps the Cloudflare `custom_hostnames` API in pure web-standard `fetch`, injected into
    `createControlPlaneApi` exactly like the WfP uploader — so the transport holds no
    Cloudflare credential and the builder never holds one (D-34). Binding a **custom** domain
    calls `create` (→ `verifying`, storing the DNS records the tenant must publish); a
    **platform** mint under `PLATFORM_BASE_DOMAINS` rides the wildcard cert and goes straight
    to `active` with no per-hostname call.

  - **A scheduled reconcile pass** (`reconcilePendingHostnames`, wired into the control-plane
    worker's `scheduled()`) polls every `verifying` domain to `active`/`failed` and retries
    any stuck `pending` custom bind — issuance self-heals without a human. A new
    `POST /hostnames/:hostname/verify` route (and `substrat hostnames verify`, and the
    dashboard's _Check again_) re-polls on demand.

  - **New `@substrat-run/psl`** vendors the Public Suffix List + the canonical matching
    algorithm (no runtime fetch, web-standard only). `resolveCookieDomain` now rejects a
    cookie whose Domain is a public suffix (`co.uk`, `pages.dev`) — a real guard where the old
    label-count check waved multi-level suffixes through — and `bindHostname` refuses a custom
    domain that is a bare public suffix.

  - **Contract + storage.** `hostnameBinding` gains `customHostnameId` and `validationRecords`
    (additively, defaulting to null/[]), plus a `verifying` status and a `dnsRecord` shape. Both
    adapters get the two columns (additive ALTER), a `setHostnameIssuance` writer, and a
    `status` filter on `listHostnames` (index-backed) for the reconcile pass.

  - **The dashboard Domains view is wired to the live control plane** (`/api/domains`): list,
    add a custom domain (shows the DNS records to publish), _Check again_, and remove — no more
    mock rows. Removing a custom domain releases the Cloudflare custom hostname.

  Absent a SaaS zone (dev / self-host), a custom bind records `pending` and issuance simply
  does not run — existing behavior is unchanged until `CF_SAAS_ZONE_ID` is configured.

### Patch Changes

- Updated dependencies [2bdd22b]
  - @substrat-run/contracts@0.26.0
  - @substrat-run/kernel@0.26.0

## 0.25.0

### Minor Changes

- e612b98: Reap archived scopes (§4.4): free the Durable Object storage that Cloudflare never
  garbage-collects. Deleting an app archives its scope — a tombstone-only transition that
  keeps the directory row but leaves the scope DO holding every byte forever. This adds a
  terminal `reaped` state past `archived`: `reapScope` wipes the DO's storage while keeping
  the directory row (audit history + burned slug), the one irreversible scope transition, so
  it only ever leaves `archived`, `getScope` fails closed on it, and its slug is released for
  reuse. Delivered two ways over one seam — the storage wipe reaches the vertical's own
  deployment (a hosted scope's DO is CP-less) via the same `deleteScope` dispatch the snapshot
  GC uses: a staff-only `POST /tenants/:t/scopes/:s/reap` (armed in the console behind a
  type-the-slug dialog, since there is no restore), and a `runPlatformSweep` phase that reaps
  scopes archived longer than `SCOPE_RETENTION_DAYS` — opt-in and unset by default, because
  the reap cannot be undone. Both adapters gain an additive `archived_at` column (stamped on
  archive, cleared on unarchive) to age the sweep, and their `(tenant_id, slug)` unique index
  becomes partial on the live statuses so a retained tombstone never blocks the slug reuse the
  pre-check already intends — closing a latent gap where archived slugs could not actually be
  reclaimed.
- caedb1c: A prod promote no longer strands a legacy scope's data, and the in-place serve is honest and
  complete end-to-end (#321). #287 shipped the serve-in-place, but existing (pre-#286) scopes were
  never migrated onto the stable serving script, so every promote re-stranded them: the private-
  vertical rebind cascade advanced a legacy scope's version to the incoming version's fresh,
  empty per-version dispatch script, `0001-init` re-ran against empty storage, and the app rendered
  a no-access page that read as an auth bug rather than data loss.

  - **Adopt-before-rebind on promote.** For a dispatch-backed vertical, the host rebind cascade is
    skipped (an embedded vertical, with no per-version script, keeps it) and the control-plane-api
    prod-promote handler owns adopt-then-rebind in the correct order: after a successful in-place
    serve, each still-legacy owned scope is adopted onto the stable serving script — its bytes moved
    off the per-version script _before_ any version pointer advances — then rebound. Retry-safe:
    nothing rebinds until the adopt succeeds, so a failed serve strands nothing and a re-promote
    resumes. A shared `adoptScopeOntoServing` primitive backs both this and the explicit endpoint.

  - **A builder-triggerable backfill for existing installs.** `substrat scope adopt-serving <scopeId>`
    migrates one legacy scope; `--vertical <slug>` (and `POST /verticals/:slug/adopt-serving`)
    backfills every still-legacy scope of a vertical. Idempotent.

  - **`scope restore` accepts an adapter-sqlite scope file and errors actionably.** `importDump`/
    `loadDump` re-assert the kernel spine after the drop-then-replay, so a dump that omits
    `_substrat_roles`/`_substrat_tenant_tuples` (an adapter-sqlite scope file keeps them in its
    directory db) no longer leaves the target missing spine tables and crashing a later check with a
    bare `no such table` → the detail-less `internal error` the field report hit. The restore route
    returns an actionable 422 instead of the generic 500.

  - **A failed in-place serve stops reading as "deployed."** `servingVersionId` is added to the
    channel surface (`VerticalChannel` + both adapters' `listChannels`): a prod promote moves the
    channel pointer before the serve, so when the serve fails `servingVersionId !== versionId` is the
    honest signal that the scopes still run the previous code. `substrat versions`, the dashboard
    deployments view, and the console surface the divergence and prompt a re-promote.

  - **An empty role projection is a platform condition, not only a per-app 403.** A new
    `GET /tenants/:t/scopes/:s/health` reports `roleProjectionEmpty` for an active scope whose served
    DO has zero projected roles (the silent state the field report chased through a migration-journal
    diff); the console Scopes detail raises it as a flagged condition.

  Prevents future stranding and gives a migration path for existing installs. Recovering data already
  stranded by an earlier bad promote (locating the specific prior per-version script) is a separate
  ops task, out of scope here.

- f0df69a: Tenant delete with a grace window (§4.8, #36): reclaim a deleted tenant's data instead of
  stranding it forever. `deleting` was a dead status — written once (a dashboard team-delete)
  and never consumed, so a tenant marked for deletion kept every byte. This finishes the
  lifecycle as the tenant analogue of §4.4's scope reap.

  `tenantStatus` gains a terminal `reaped` past `deleting`, and the `tenants` row gains a
  `deletingAt` timestamp (stamped on entering `deleting`, cleared on un-delete) so the grace
  window can be aged. `deleting` stays a reversible pause — every scope already fails `getScope`
  closed under a non-active tenant, so nothing is destroyed until a reap, and an un-delete (→
  `active`) restores the tenant whole. `reapTenant` (new on `HostAdmin`, directory-side only)
  clears the tenant's PII/config directory rows — identities and identity pools, membership
  tuples, roles, entitlements, orgs — and flips the row to a `reaped` tombstone, keeping the
  `tenants` row (burned slug + history) and `_substrat_admin_log` whole. It refuses any tenant
  not in `deleting`; `reaped` is unreachable via `setTenantStatus`.

  Delivered over one seam, two ways: a staff-only `POST /tenants/:t/reap` ("reap now", armed in
  the console behind a type-the-slug dialog, refused with 409 unless the tenant is `deleting`),
  and a `runPlatformSweep` phase that reaps tenants whose `deletingAt` is older than
  `TENANT_RETENTION_DAYS` — opt-in and unset by default, because the reap is irreversible. The
  per-scope byte-wipe runs above the kernel: the reaper archives-if-needed then reaps each scope
  through the existing `reapScopeFn` seam (so the control plane's orchestrated per-scope wipe
  applies for free), then clears the directory via `reapTenant`.

  Also settles #36's retention question: the admin log is the compliance witness (bokföringslagen
  §5.3) and is deliberately **never swept** — no TTL. The bound against dumping an ever-growing
  table lives on the read surface instead: `GET /admin-log` now defaults a page size (the
  in-process `auditLog` stays unbounded, so an internal caller that wants everything still gets it,
  and `nextCursor` walks the whole log).

  Full-tenant export (GDPR Art. 20 portability) is intentionally out of scope here — the per-scope
  `exportScope` seam it builds on already exists.

### Patch Changes

- Updated dependencies [e612b98]
- Updated dependencies [caedb1c]
- Updated dependencies [f0df69a]
  - @substrat-run/contracts@0.25.0
  - @substrat-run/kernel@0.25.0

## 0.24.0

### Minor Changes

- 72b1128: Entitlements express a plan (#33): the two-column SKU flag grows `expiresAt`,
  `quota`, `plan` and `grantedAt`/`grantedBy`. Expiry is the one field the kernel
  itself enforces — an expired grant fails closed at the per-invoke gate exactly as
  if revoked, checked lazily at read like tuple expiry (never swept), and the row
  stays in `listEntitlements` so a lapsed trial reads as lapsed rather than
  never-granted. Quota and tier are expression only, per the D-33 reframe: they
  describe the builder's subscription, and counting usage against them is the
  builder portal's job — which is why plan _expression_ lands ahead of billing
  (#39 stays blocked on meters). Grant calls are PATCH-shaped: omitted fields
  preserve what the row carries (a bare re-grant on an idempotent provisioning
  path cannot silently turn a trial perpetual), explicit null clears, and any
  effective change is a renewal audited with before/after. `listEntitlements` now
  returns `EntitlementGrant[]` instead of `string[]`; the PUT route accepts the
  plan as an optional body (a bodyless PUT stays the bare-flag grant); both
  adapters widen `_substrat_entitlements` with nullable columns via the existing
  ensure-column path, so legacy rows read as perpetual boolean flags — exactly
  their old semantics. The console shows and edits the plan half; Callout's boot
  mirror forwards whole grants so the shared plane never sees a trial as
  perpetual.
- 1cfce31: A hosted vertical reads its entitlements at request time from a scope-local projection (#304),
  settling kernel open-question 5 with the same answer as the routing cache.

  Entitlements used to be a coordinator-only, trust-at-provision check: it gated _module loading_,
  but a dispatched worker could not read `plan`/`quota`/`tier` at request time — the `CONTROL_PLANE`
  binding is forbidden by the sandbox contract (#302) — and a CP-less scope short-circuited the gate
  to `true`, enforcing nothing in-request, not even expiry.

  Entitlements are now **projected into each scope** alongside roles and tenant tuples, extending the
  scope-local-permissions machinery rather than duplicating it:

  - **`OperationContext` gains `entitlement(key)` and `entitlements()`** — the sanctioned request-time
    read. Returns the live view (`key`, `plan`, `quota`, `expiresAt`) or `null`; expiry is applied at
    read, so a non-null result is always live. A hosted scope reads its local projection; a
    console-managed scope reads over the same RPC the permission checker uses. New `EntitlementView`
    contract type.
  - **The per-operation gate fails closed against the projection** on the scope-local path — expiry
    and revocation now enforce at request time in a hosted vertical, not only at provision.
  - **A grant/revoke fans out to invalidate** the projected scopes — the event-invalidation half of
    kernel open-question 5's answer (cached in scope DOs with event invalidation), deliberately the
    same project-on-write mechanism the routing/suspension cache defers to.

  Two posture calls, per #33's grain:

  - **Expose, don't enforce** `quota`/`plan`: the kernel gates presence + expiry; the vertical reads
    the number and enforces its own quota (no kernel usage-counting).
  - **Fail-closed enforcement flips per scope** via an `entitlements_enforced` marker set the first
    time entitlements are projected — a scope provisioned before #304 keeps trusting upstream until a
    fan-out / reconcile / re-provision back-fills it, so the switch to strict enforcement strands no
    live scope.

  `provisionScopeLocal` accepts an optional `entitlements` list (the platform passes the tenant's
  grants at provision). Scoped out as a follow-up: the platform→dispatched-vertical provision path
  (control-plane-api) does not yet _pass_ entitlements into `provisionScopeLocal`, so re-projection to
  a live dispatched worker rides re-provision/reconcile until that is wired; expiry still enforces
  locally meanwhile, because the projected row carries it.

- aa503c2: Record what authorized a mutation on its event, and what was refused (K-34, K-35).

  **K-34 — authorization on the event envelope.** `ctx.check` computes a `Decision` whose
  allow branch carries the proof chain, and the kernel discarded it — so a mutation-event
  recorded who acted but never under what authority. `DomainEvent` gains an optional,
  kernel-stamped `authorization: {permission, grant?}[]`: the checks the emitting operation
  passed, plus — when the allow came via a capability grant rather than a role — the granting
  tuple's `object` (the entity/node it was granted on). The shape correction from the design
  note: there is no grant _id_ — a grant is a relation tuple with no surrogate key, so the
  tuple's object is what names it; `contracts` exports `grantRefFromProof` for this. The full
  proof chain is not persisted (`explain` re-derives it); only the pointer re-derivation
  cannot recover — which check was consulted at write time — is kept. Module code can neither
  supply it (not on `DomainEventInput`) nor suppress it; system/override actors are
  unconditionally allowed, so their checks are not recorded. The operation context is now
  built fresh per invoke so the accumulator cannot leak across operations.

  **K-35 — a scope-local denial log.** `assertAllowed` threw `PermissionDenied` and nothing
  recorded it. A denial happens in the scope's serialization domain and rolls its own
  operation back, so it cannot reach the directory access log and would be erased if written
  in the operation's transaction. It now lands in a scope-local `_substrat_denials` (actor,
  permission, node, operation, at, drained_at), recorded at the operation boundary the moment
  a `PermissionDenied` unwinds it — a fresh autocommit write after the rollback, so it
  survives. Only enforced denials record; a bare `ctx.check` a module branches on is not a
  denial. `PermissionDenied` now carries the checked `permission` and `node`.

  Both surfaces are additive kernel-schema changes (a nullable `_substrat_outbox.authorization`
  column and the new `_substrat_denials` table), applied on both adapters (pure-SQLite and the
  DO port) via KERNEL_DDL + an additive column on existing scopes. Legacy outbox rows read as
  `authorization` NULL — honestly unrecorded, not empty. Held to the same contract on both
  adapters by new cases in the permission contract suite.

### Patch Changes

- Updated dependencies [72b1128]
- Updated dependencies [1cfce31]
- Updated dependencies [aa503c2]
- Updated dependencies [5a3ef82]
- Updated dependencies [4c275df]
- Updated dependencies [d4bf108]
  - @substrat-run/contracts@0.24.0
  - @substrat-run/kernel@0.24.0

## 0.23.0

### Patch Changes

- Updated dependencies [6a86837]
  - @substrat-run/contracts@0.23.0
  - @substrat-run/kernel@0.23.0

## 0.22.0

### Minor Changes

- bc6d0fa: In-place deploys (#286, K-33): version updates carry scope data forward. Verticals now
  serve from ONE stable dispatch script per vertical — a prod promote re-uploads the
  promoted version's bundle onto that unchanged name (modules read back from the
  per-version archive script, metadata from the version's retained manifest), so scope
  DOs and their data stay put while the code moves, and kernel migrations finally run in
  place. In-place uploads keep existing secrets (`keep_bindings`) and send only the
  DO-class delta, diffed against directory-recorded serving state. Routing is per-scope
  truth (`scopes.servingRef`, COALESCEd over the bound version's ref); new scopes are
  born on the serving script, legacy scopes hop once via the new adopt-serving endpoint
  (export → restore → flip, data-first). Safety net: versions carry a code-only vs
  schema-change signal (migration-digest diff), the scope DO takes a PITR bookmark
  immediately before an upgrade's migration pass, and a new audited, time-boxed rewind
  (`rewindScope`, 24h window unless forced) restores schema and data to that instant.
  New `/internal/bookmarks`, `/internal/rewind` (and Meridian's previously missing
  `/internal/restore`) vertical routes; new `HostAdmin` methods (`verticalServing`,
  `setVerticalServing`, `versionManifest`, `setScopeServingRef`,
  `scopeMigrationBookmarks`, `rewindScope`).

### Patch Changes

- Updated dependencies [bc6d0fa]
  - @substrat-run/contracts@0.22.0
  - @substrat-run/kernel@0.22.0

## 0.21.0

### Minor Changes

- 3354e26: Restores heal their own permission model: `CloudflareScopeHost.projectRolesLocal`
  re-applies a vertical's code-defined role definitions to one scope (scope-level
  tuples untouched), and `VerticalClient.restoreScope` now carries `tenantId` so a
  vertical's `/internal/restore` can invoke it after the import. A dump captured from
  a CP-full world carries tuples but an empty roles table — without the repair, every
  check denies while /me still names the role.

### Patch Changes

- @substrat-run/contracts@0.21.0
- @substrat-run/kernel@0.21.0

## 0.20.0

### Minor Changes

- a39a024: Backup restore / backout (§8's write half): `ScopeHost.restoreScope` loads a
  `ScopeDump` into an EXISTING scope in place (drop-then-replay, migration frontier
  included) — audited as `restoreScope`, refusing unknown scopes. Threaded end to end:
  `restoreScopeLocal` on the Cloudflare host, `/internal/restore` on the vertical
  surface (VerticalClient + the Manyfold reference worker), a staff-only
  `POST /tenants/:tenantId/scopes/:scopeId/restore` control-plane route that delegates
  to the bound version's deployment, and `substrat scope restore <scopeId> --file
<backup>` — accepting a `scope pull` .sqlite, a local adapter-sqlite scope file, or
  a .dump.json.

### Patch Changes

- Updated dependencies [d18d788]
- Updated dependencies [a39a024]
  - @substrat-run/contracts@0.20.0
  - @substrat-run/kernel@0.20.0

## 0.19.0

### Minor Changes

- 83aa7fd: feat: `definePlatformSweeperDO` — the Cloudflare trigger for `runPlatformSweep` (scheduler.md §3.0, the last blocker on the Scrive poll path, #96)

  A singleton Durable Object whose `alarm()` runs one platform-sweep pass and re-arms itself only
  after the pass settles — the workerd analogue of the kernel's `startPlatformSweeper`, with the
  same non-overlap guarantee (a concurrent kick joins the in-flight pass; the next alarm is a gap
  after settle, never a fixed rate; a pass that sinks whole is reported and the loop re-arms). An
  alarm rather than a cron because a hosted vertical is pushed into a Workers-for-Platforms
  dispatch namespace, where `triggers.crons` is not honoured — the alarm self-arms from code
  (`ensureArmed()`, idempotent) and needs no wrangler config; where a cron IS available, point
  `scheduled()` at `ensureArmed()` as the safety net. Exercised end to end in workerd: a real
  alarm drives the real `runPlatformSweep` against live SCOPE/CONTROL_PLANE Durable Objects.

  The Scrive connector's README now points its "schedule the poll" caveat at both shipped
  triggers (node interval / workerd alarm) and names the one remaining deployment gap: a
  control-plane-less vertical has no connection directory to enumerate, so its sweep waits on
  connections becoming reachable from the vertical's runtime.

### Patch Changes

- Updated dependencies [b4a6bee]
  - @substrat-run/contracts@0.19.0
  - @substrat-run/kernel@0.19.0

## 0.18.0

### Minor Changes

- d18a247: `HostAdmin.setTenantName` + `PATCH /tenants/:tenantId` — a display-only rename (the
  slug, which registry ids key on, never moves). The dashboard's identity mirror uses
  it to keep the shared directory's tenant names in step with team names, so the CLI's
  workspace picker shows the organization, not a placeholder; the CLI now lists
  workspaces name-first.

### Patch Changes

- Updated dependencies [d18a247]
  - @substrat-run/contracts@0.18.0
  - @substrat-run/kernel@0.18.0

## 0.17.0

### Patch Changes

- @substrat-run/contracts@0.17.0
- @substrat-run/kernel@0.17.0

## 0.16.0

### Minor Changes

- b23c0a7: The Data tab grows a SQL console (#219): `HostAdmin.queryScope` runs ONE read-only SQL
  statement against a scope's own database, next to the table-shaped reads that stay safe
  by construction. User SQL reaching the DB moves the safety to statement-level
  enforcement, in two layers shared across adapters:

  - the kernel's `assertReadOnlyQuery` — a comment/string/identifier-aware token scan
    that rejects multi-statement input, a first keyword outside SELECT/WITH/VALUES/
    EXPLAIN, and any bare write/DDL/session verb anywhere (`WITH … INSERT INTO` is valid
    SQLite, so the first keyword alone proves nothing); deliberately over-strict, since a
    false positive costs a quoted identifier and a false negative forges the spine;
  - an adapter-authoritative backstop: better-sqlite3's `prepare().readonly`
    (sqlite3_stmt_readonly) on the pure adapter, and a transaction that ALWAYS rolls
    back inside the ScopeDO, whose `exec` has no read-only flag.

  Results are positional rows capped at `SCOPE_QUERY_ROW_MAX` (200) with a `truncated`
  flag — a ceiling, never an error. Same K-3 (tenantId, scopeId) cross-check and K-24
  access log as the table reads; the logged argument is the SQL itself. The refusal
  message prefix (`read-only console:`) is contract — pinned by the shared suite against
  both adapters and mapped to 400 by the transport.

  Transport: `POST /tenants/:tenantId/scopes/:scopeId/query` with the same
  vertical-delegation as the table reads (`VerticalClient.queryScope` →
  `/internal/query`); a vertical that cannot answer safely refuses with its own status,
  relayed verbatim — auth-server keeps refusing via its `/internal/*` 501 catch-all,
  because its DO redacts secret-bearing columns on table reads and arbitrary SQL would
  walk around the redaction. Editing rows stays out of scope forever: a write here would
  bypass the event log and forge the spine.

### Patch Changes

- b2ab362: The kernel and directory DDL now go through `splitSqlStatements` instead of a naive
  `split(';')` (#164). A `;` inside a `--` or `/* */` comment in `KERNEL_DDL` truncated the
  surrounding `CREATE TABLE` and every scope failed closed at DO construction with
  "SQL code did not contain a statement" — while passing locally on SQLite, whose `exec`
  takes the whole blob. The SQL-aware splitter already existed in the same file and was
  already used for migration blobs; the DDL paths (ScopeDO's `KERNEL_DDL`, ControlPlaneDO's
  `DIRECTORY_DDL` — the last two raw `.split(';')` on SQL in source) just didn't use it.

  Both DDL blobs now open with a comment deliberately containing a `;`, mirroring the
  contract-tests migration tripwire, so a regression to naive splitting fails every
  provisioning test immediately rather than waiting for the next unlucky DDL edit.

- Updated dependencies [b23c0a7]
- Updated dependencies [81e9408]
  - @substrat-run/contracts@0.16.0
  - @substrat-run/kernel@0.16.0

## 0.15.0

### Minor Changes

- ec89a88: Vertical lifecycle: delete a vertical, and block new installs of one.

  **`deleteVertical`** (HostAdmin + `DELETE /verticals/:slug`, staff-only): removes the
  registry row, its versions, and its channels — **refused while any scope is still
  bound** to the vertical, naming the count, so a delete can never strand a live scope's
  version pin or routing. Deployed dispatch scripts are left as orphans for the cleanup
  script (#248), never reaped inline. Audited. The console's vertical detail card gets a
  type-the-slug-to-confirm Delete.

  **`installsBlocked`** (new registry flag + `setVerticalInstallsBlocked` /
  `POST /verticals/:slug/install-block`, staff-only): the install kill-switch, orthogonal
  to `listed`. A blocked vertical is hidden from the dashboard's install catalog and the
  control plane refuses to provision an instance of it (403) — for everyone, owner
  included. Existing scopes keep serving: it gates provisioning, not serving. Additive
  `installs_blocked` column in both adapters (attempt-and-tolerate migration, default 0).
  Console gets a Block/Allow installs toggle and a "blocked" badge.

  The console also now shows **timestamps**: when each version was pushed (table +
  promote picker), when each channel pointer last moved, and when a vertical was
  registered.

### Patch Changes

- cd32011: Marketplace apps/verticals split + the empty-marketplace fix.

  **Adapters:** `registerVertical` now refreshes `listed` on an identical re-registration
  of a **builtin** vertical (it is seed metadata, derived from the catalog's `connected`
  flag). Rows registered before the `listed` column existed (migration default 0) were
  stuck unlisted forever, so the hosted marketplace rendered empty. A pushed (`cli`/`git`)
  vertical's `listed` stays untouched — re-pushing a published vertical still cannot
  silently unpublish it.

  **Dashboard:** the create-app page is now pure instantiation, grouped **Marketplace**
  (published) and **Your verticals** (your team's own, badged Private/Published, disabled
  until a version is promoted to prod). The Deployments page is renamed **Verticals**
  (`#/deployments` stays as an alias) and takes over the supply side: the GitHub
  import + one-click CI scaffold move there from create-app. `GET /api/catalog` returns
  `{owned, listed, source, installable}` and, in connected mode, merges the shared
  control plane's registry — so a pushed vertical shows up and (via the same fallback in
  `installSpecFor`) installs in production, not just embedded mode.

- Updated dependencies [cd32011]
- Updated dependencies [ec89a88]
  - @substrat-run/contracts@0.15.0
  - @substrat-run/kernel@0.15.0

## 0.14.1

### Patch Changes

- cb6131c: docs: point every published package's `homepage` at its substrat.net page and
  swap the stale `substrat.ahlstrand.es` doc links in READMEs for `substrat.net`.
  Add the three missing READMEs (`engine-booking`, `cli`, `control-plane-api`).
  Metadata/docs only — no code or API change; a republish is needed for the
  updated README + homepage to render on npm.
- Updated dependencies [cb6131c]
  - @substrat-run/contracts@0.14.1
  - @substrat-run/kernel@0.14.1

## 0.14.0

### Minor Changes

- 6a7768a: Add a declarative environment surface to the module manifest, carried on the registry.

  - **`envVarSpec` / `EnvVarSpec`** and an optional **`envSpec`** block on `moduleManifest`: a
    vertical declares the environment it needs — key, label, description, placeholder,
    `required`, `secret`, `default`, `group` — self-describing so a host or console can render a
    config form and validate required keys before deploy. Additive-only (decision 28).
  - **`resolveEnvSpec(spec, raw)`** resolves a declared spec against a raw environment (a Worker
    `env`, `process.env`, …): it reads only the declared keys (so the manifest is the single
    source of what an app consumes), applies each `default`, and reports absent `required` keys
    without throwing.
  - **The registry carries a vertical's `envSpec`.** A new `env_spec` column is added
    additively to the vertical registry in both the SQLite and Cloudflare adapters;
    `registerVertical` stores the spec and an otherwise-identical re-registration refreshes it.
    This lets a host/console render a config form for any registered vertical — a bundled
    builtin or a pushed builder vertical — without loading its code.
  - **The push flow carries it.** The `deployManifest` accepts an optional `envSpec`, and the
    `/verticals/:slug/deploy` handler passes it through `registerVertical` — so a pushed
    vertical's declared config reaches the registry (and the dashboard form) like a builtin's.

### Patch Changes

- Updated dependencies [6a7768a]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
  - @substrat-run/contracts@0.14.0
  - @substrat-run/kernel@0.14.0

## 0.13.0

### Minor Changes

- fa0707c: **Member invites (Phase 2) — the post-setup join path.** Once a workspace is set up it's
  invite-only; this adds the flow that lets teammates in:

  - **IdentityDO** gains an `invite` directory (token _hash_ only) + `createInvite` /
    `listInvites` / `inviteExists` / `revokeInvite` / `claimInvite`. Claiming binds the
    invitee's subject to a pre-minted member principal.
  - **`CloudflareScopeHost.assignScopeRole(scopeId, principal, roleKey)`** — the member half
    of `provisionScopeLocal`'s owner grant: grant a principal a role at scope level so its
    permissions resolve from the scope's own storage (covered by two new workerd tests).
  - **Meridian**: admin-only `POST/GET /api/invites` (+ `…/revoke`) mint/list invites (role
    granted at creation, one-time accept link returned, plaintext token never stored);
    `POST /api/accept-invite` claims one while signed in; the sign-up gate also opens for a
    valid `?invite=` token. SPA: an admin **Access** tab (invite at a role, copy the link,
    revoke) and an **AcceptInvite** screen driven by `?invite=<token>`.

  Roles a teammate can be invited at are this vertical's roles (hr-admin | manager | payroll);
  employees (HR records) remain separate.

- 74c9d7b: Add `unassignRole` and `unlinkIdentity` to the `HostAdmin` surface — the inverses of `assignRole` and `linkIdentity`, so authority granted through the kernel can also be taken back.

  - `unassignRole(actor, assignment)` revokes a role assignment by tombstoning the role tuple (K-21): the checker stops resolving it, the tuple stays as audit evidence, and a later `assignRole` of the same `(principal, role, node)` reactivates it. Idempotent.
  - `unlinkIdentity(actor, tenantId, principal)` severs a principal's login from a tenant — keyed by principal (so the caller needs no external subject) and a DELETE rather than a tombstone, so `listIdentityTenants`/`resolveIdentity` stop returning it and a re-invite can re-link a fresh principal.

  Both are implemented in the SQLite and Cloudflare adapters (with a generic tenant/scope tuple revoke on the Cloudflare DOs) and add matching `adminAction` log entries. Together they unblock self-serve member removal: cut a member's access and drop the team from their surface.

### Patch Changes

- Updated dependencies [74c9d7b]
  - @substrat-run/kernel@0.13.0
  - @substrat-run/contracts@0.13.0

## 0.12.0

### Minor Changes

- 73c0cdb: **A vertical now records its owning tenant (builder-plane.md Phase 1b).** The registry
  gains an `owner_tenant` column: `NULL` = platform-owned (Callout, the dashboard), a value
  = the tenant that pushed it. Ownership is the gate a later phase checks for who may push
  new versions and manage a vertical's non-prod channels.

  - **`vertical.ownerTenant`** (contracts) — nullable branded `TenantId`; `registerVerticalInput`
    takes it optional (defaults to `null`, so a staff/platform push keeps passing
    `{slug, name, source}` unchanged).
  - **Migration in each adapter** — `owner_tenant TEXT` added idempotently to the `verticals`
    table (`ensureDirectoryColumns` in sqlite, `addColumn` in `control-plane-do`), so an
    existing directory backfills to platform-owned.
  - **Claim-on-first-push** — `registerVertical` fixes a slug's owner at first push: a later
    registration under a _different_ owner (or an attempt to claim a platform vertical) is
    refused, naming both owners. Identical re-registration stays idempotent.

  The `<tenant>/<name>` slug prefix that keeps builder slugs globally unique is constructed at
  push time in a later phase; this change is the ownership column + claim mechanism it rests on.

  Verified: sqlite (147) + cloudflare (146) suites pass, including a new shared assertion that
  a registered owner round-trips through `listVerticals` and that a conflicting owner is refused.

- aa786b7: **Scope-local permissions, Phase 1 — the ScopeDO can evaluate permissions from its own storage (docs/architecture/scope-local-permissions.md).**

  The read side of taking the shared control-plane DO off the request hot path. Behaviour-preserving on its own: a scope's `permission_source` defaults to `control-plane`, so the existing RPC path is used unchanged — this only makes the local path _possible_, for Phase 2 to activate.

  - **`createLocalControlPlaneReader(sql)`** (`checker.ts`) — a `ControlPlaneReader` backed by two new ScopeDO tables (`_substrat_tenant_tuples`, `_substrat_roles`) instead of an RPC to the singleton directory. Returns the same rows the RPC reader does (the checker's `live()` filter still drops tombstoned/expired); an empty projection yields `[]` / `undefined`, i.e. **deny — fail closed**. A tombstoned role definition reads as absent.
  - **The checker's reader is chosen per call** — `local` once a scope is projected (or whenever there is no `CONTROL_PLANE` binding to read, for a CP-less vertical), else RPC. Reading the marker is a cheap local indexed lookup; the source can flip at runtime.
  - **Projection write primitives** on the ScopeDO — `projectRole`, `revokeProjectedRole`, `projectTenantTuple`, `setPermissionSource` — the surface the coordinator's fan-out will call in Phase 2.
  - **`CONTROL_PLANE` is now optional** on the ScopeDO env (a projected / CP-less scope needs no binding).

  Verified: the full adapter permission + scope-host contract suites pass **unchanged** (RPC parity), plus new tests proving the local reader is parity with RPC, that a tombstoned projection stops granting (K-21), and that flipping a scope to `local` with nothing projected **denies even where RPC would allow** (the load-bearing fail-closed property).

- d83f521: **Scope-local permissions, Phase 2 — projection on write (docs/architecture/scope-local-permissions.md).**

  The write side that activates Phase 1's local reader: the coordinator projects a tenant's roles + tenant-level tuples INTO its scopes, so they evaluate permissions from their own storage and the shared control-plane DO leaves the request hot path. Behind a **default-off** flag, so behaviour is unchanged until a deployment opts in.

  - **`CloudflareScopeHostOptions.scopeLocalPermissions`** (default `false`). On: every tenant-level write **fans out** the tenant's current role/tuple state into all its scopes, and a newly-provisioned scope is projected + flipped to local from the start.
  - **Fan-out is a full re-sync** (`applyProjection` replaces a scope's projected set), hooked after every tenant-level mutation — `defineRole`, tenant `assignRole`/`grant`/`grantToOrg`, `addMember`/`removeMember`. Uniform, so it cannot miss a mutation type; a scope-level assignment/grant/entity write stays a local scope tuple and needs no fan-out.
  - **`reconcileTenantProjection(tenantId)`** — the reconciliation sweep + the back-fill for scopes provisioned before the flag was on. Idempotent full replace, safe on a schedule or on demand; the backstop for any dropped fan-out (a revoke that didn't propagate).
  - **`ControlPlaneDO.dumpTenantTuples`** — reads a tenant's full tuple set (incl tombstones) for the projection.

  Consistency: scope-level grants stay synchronous + immediately consistent; only tenant-level changes are eventually consistent across a tenant's scopes (bounded by the fan-out + sweep) — the trade the RFC makes (role changes are rare, requests constant).

  Verified: the RPC permission + scope-host contract suites pass **unchanged** (flag off), plus new fan-out tests — a tenant role reaching scopes that existed _before_ it was assigned, scope-role confinement, org-membership + org-grant fan-out, a membership tombstone fanning out to deny, and `reconcileTenantProjection` repairing a deliberately-drifted scope.

- 0ae7d0f: **Scope-local permissions, Phase 3a — a control-plane-optional host (the CP-less vertical enabler).**

  The reusable capability behind an untrusted / scope-local vertical (docs/architecture/scope-local-permissions.md): a `CloudflareScopeHost` that runs with **no control plane at all**.

  - **`CloudflareScopeHostOptions.controlPlane` is now optional.** Absent, the host uses a **null-object control plane**: the hot path a served scope actually touches becomes trust-the-upstream — `validateScopeAccess` / `setMigrationState` no-op (the router already gated lifecycle + tenancy from the shared directory), `tenantHoldsEntitlement` returns `true` (the SKU was enforced on the shared plane at provision, so a scope that exists here was granted it), and audit no-ops (the shared plane owns the spine). Every other directory method throws — that surface genuinely is unavailable.
  - **`provisionScopeLocal(...)`** — the entry a CP-less vertical's `/internal/provision` calls: migrate the scope's modules, project the vertical's role definitions locally, grant the owner a role at scope level, and evaluate permissions from the scope's own storage. No tenant-level tuples, no control plane.

  Verified: the RPC + fan-out suites pass unchanged, plus new tests — a CP-less host serving an owner's permission from the scope alone (no control plane, entitlement trusted), denying a stranger (fail closed), and the admin directory surface throwing a clear "control plane unavailable".

  Phase 3b makes Callout the first vertical to run on this — dropping its `CONTROL_PLANE` bindings, trusting the router-asserted node, and deploying into the WfP dispatch namespace.

- 518ea07: **Deleting an app reclaims its slug + hostname.** A failed or deleted app used to strand
  its scope slug and hostname forever — no way to reuse the name.

  - **A deleted app is now ARCHIVED, not suspended** (`deprovisionApp`): archive is the
    terminal delete state — offline (`getScope` fails closed), record retained (audit), and
    it _releases_ the name (suspend is reversible, so it keeps it).
  - **`archiveScope` is allowed from `provisioning`** (both adapters), so a scope whose
    provisioning never completed (a failed create) can be abandoned instead of stranding
    its name.
  - **Slug + hostname uniqueness ignore `archived` scopes** — the scope-slug check excludes
    archived scopes, and `bindHostname` reclaims a hostname whose holder is archived. So
    delete → recreate with the same name works, at the same `<name>.<jur>.substrat.run`.

  Verified: adapter suites (146) + dashboard suites (11) pass, including a new assertion
  that after deleting an app, a new one takes the same slug _and_ the same clean hostname.

### Patch Changes

- 0572a3b: **Typecheck on the native (Go) TypeScript compiler — `typescript` 5.6 → 7.**

  TypeScript 7 (the native compiler, formerly the `tsgo`/`@typescript/native-preview`
  rewrite) is now GA as `typescript@latest`. The binary is still `tsc`, so every package's
  `tsc -p … --noEmit` script is unchanged — only the toolchain pin moves. No source or
  public API changes; this bumps the published packages solely because their build now runs
  through the native compiler.

  Full-workspace `pnpm -r typecheck` drops to ~3s wall; per-package the native checker is
  roughly an order of magnitude faster (kernel 1.33s → 0.07s, control-plane-api 1.50s →
  0.12s, engine-invoicing 0.91s → 0.06s on this machine).

  Two migration deltas TS7's stricter resolution surfaced (both green on 5.6, red on 7):

  - **CSS side-effect imports (`TS2882`).** `import './ui.css'` in the six Vite app/admin
    surfaces now needs an ambient declaration. Fixed the way `demos/meridian/app` already
    did it — `"types": ["vite/client"]` in each app `tsconfig.json` (vite/client declares
    `*.css`) — rather than adding a stray `vite-env.d.ts`.
  - **`boundary-lint` node globals (`TS2584`/`TS2591`).** The linter CLI's `process`,
    `console`, and `node:fs`/`node:path` imports stopped resolving because the base tsconfig
    leaves `types` unset and TS7 no longer implicitly pulls in `@types/node` here. Added an
    explicit `"types": ["node"]` to `packages/boundary-lint/tsconfig.json`.

  Note: TS7 is a major bump that drops deprecated 5.x behavior. Editors should run their
  TS Server on 7 to keep CLI and IDE diagnostics aligned.

- Updated dependencies [73c0cdb]
- Updated dependencies [1dff2bd]
- Updated dependencies [66e752b]
- Updated dependencies [0572a3b]
  - @substrat-run/contracts@0.12.0
  - @substrat-run/kernel@0.12.0

## 0.11.0

### Minor Changes

- 7e17b16: **Connector state, and idempotent dispatch — the Scrive connector no longer duplicates
  documents on retry.**

  The connector took an injected `onDispatched` callback because it had nowhere to record what
  it had done. Delivery is at-least-once, so a redelivery created a _second_ Scrive document —
  duplicate legal paperwork to real signatories.

  The obvious fix — write the dispatch record into the scope — **deadlocks**, confirmed with a
  spike: a connector runs inside the scope's post-commit dispatch, and re-entering the scope
  actor from there waits on the task that is waiting for it. So the ledger lives in the
  **directory**, which a connector reaches through `ctx.admin` without touching the scope:

  ```ts
  HostAdmin.putConnectorState(connectionId, key, value);
  HostAdmin.getConnectorState(connectionId, key);
  ```

  Arbitrary JSON, keyed by `(connection, key)`, in a new `_substrat_connector_state` directory
  table on both adapters. Not audited — high-frequency machine state, one write per dispatch, the
  same class as `recordConnectionUse`. It dies with the connection: revoke cascades.

  The connector now checks the ledger before creating a document and skips if a prior dispatch is
  recorded, then records the dispatch after `start`. `onDispatched` is gone. A narrow residual
  window remains (ledger write fails after `start` succeeds → the retry still duplicates),
  closable with provider-side dedup via the `substrat_instance` tag the connector now sets.

  `getConnectorScope` (from #108) is deliberately unused here: recording a _signature_ back into
  the scope is the poll driver's job, where it runs as a top-level operation and re-entry is
  safe. Dispatch idempotency is not a scope write and must not be one.

  Contract tests on both adapters cover the state round-trip, upsert, and revoke-cascade; the
  connector's own suite proves a recorded dispatch is skipped rather than repeated.

- e4db6ed: **`HostAdmin.listConnectorState` — the read a poll driver needs to find its own outstanding work.**

  `getConnectorState(id, key)` answers "did I already do THIS one" from a deterministic key — the
  dispatch-idempotency path. It cannot answer "what is still outstanding", because a poller does
  not know the keys up front:

  ```ts
  listConnectorState(id: ConnectionId, prefix?: string): Promise<{ key: string; value: unknown }[]>
  ```

  Returns every state row for a connection, optionally narrowed to keys under `prefix`, ordered by
  key. A connector records one row per dispatch under `<provider>:dispatch:<id>`, and a scheduled
  sweep enumerates them (`prefix = '<provider>:dispatch:'`) to reconcile each against the provider.
  Without this a sweep would have to be handed every id it might reconcile, which defeats the point
  of a sweep.

  A directory-local machine read, the same class as `getConnectorState` — not audited. Implemented
  on both adapters (sqlite in-process; Cloudflare on the control-plane DO, prefix filtered
  coordinator-side to avoid LIKE/GLOB escaping); the contract-test suite covers prefix narrowing,
  ordering, the empty-match case, and per-connection isolation, so both adapters are held to the
  same behaviour.

  This is the enumeration half of the Scrive connector's poll path (#96): `drainDue` and the new
  `sweepScriveReconciliations` both still need a _timer_ to call them, which remains a deployment
  concern (no cron/alarm exists yet).

### Patch Changes

- a277bb7: **Fix: a migration whose comment or string literal contains a semicolon no longer fails only on
  Durable Objects.**

  The two scope-host adapters applied module migrations differently, and that divergence was a
  latent trap:

  - the **SQLite** adapter hands the whole migration blob to better-sqlite3's `exec`, which parses
    comments, string literals, and multiple statements correctly;
  - the **Cloudflare** adapter ran `migration.sql.split(';')` and `exec`'d each fragment — a naive
    split that truncates a statement the moment a `;` appears inside a `--` / `/* */` comment or a
    string literal. SQLite then reports `incomplete input`.

  So a migration could be **green on every node test and CI run, then fail only on `workerd`** in
  production. (Found porting Meridian to Cloudflare: an `hr_absence_ledger` column comment read
  `-- signed decimal days; balance = SUM(delta)` and broke `CREATE TABLE`.)

  The fix replaces the naive split with `splitSqlStatements` — a small SQL-aware scanner that skips
  line and block comments, copies string literals through verbatim (including the `''` escape), and
  splits only on a top-level `;`. Comments are dropped from emitted statements, so a trailing
  comment can never become a comment-only fragment that `exec` rejects either.

  To make the class of bug unmissable and keep the adapters from diverging again, the shared
  contract-test module `testMod`'s migration now deliberately contains all the hard cases — a `;` in
  a line comment, in a block comment, and in a string-literal `DEFAULT`, plus a second statement.
  Every suite that provisions a scope therefore exercises it on **both** adapters; a naive splitter
  fails provisioning outright. `splitSqlStatements` also has direct unit coverage of each edge case.

- Updated dependencies [7e17b16]
- Updated dependencies [858912e]
- Updated dependencies [e4db6ed]
- Updated dependencies [e4db6ed]
  - @substrat-run/kernel@0.11.0
  - @substrat-run/contracts@0.11.0

## 0.10.0

### Minor Changes

- 9c1f0bb: **The connection store, and the first encryption primitive in the codebase.**

  Per-tenant credentials for external providers had nowhere to live. `master-plan.md §6`
  committed to a connection store; `kernel-design.md §1` deferred "the integrations hub beyond
  its contract stub", and the stub was never written either — no `Connection` type, no
  credential storage, nothing.

  **Keyed on (tenant, vertical, provider)**, not tenant alone. A vertical is a blast-radius
  boundary (D-30) and verticals are built by different companies (D-33), so one vendor's host
  code must not reach a credential another vendor connected for the same tenant. It also
  matches how OAuth issues clients. Cross-vertical sharing, if a real case ever appears, is an
  explicit grant rather than the default.

  **`SecretBox` is a new adapter surface** — D-18 classifies the KMS as an adapter. Before this
  every `crypto.subtle` call in the repo was a one-way digest and every secret was a plaintext
  Worker binding: nothing per-tenant, nothing rotatable, nothing encrypted at rest.
  `webCryptoSecretBox` (AES-256-GCM, fresh IV per seal, key id for rotation) is the default;
  Cloudflare Secrets Store or an external KMS drop in behind the same interface. A host with no
  `SecretBox` **refuses to store a credential** rather than storing one in the clear.

  Two leaks designed out rather than remembered:

  - `_substrat_admin_log.before`/`after` take arbitrary JSON and the log is **append-only**, so
    a credential written there could never be removed. Connection mutations log metadata only.
  - `adminAction` is a closed enum that `auditLog` parses _every_ row through, so unrecognised
    actions fail the read of the whole log. Three members added.

  Revoking **destroys the sealed blob** and tombstones the row: a grant that once existed is
  evidence of why an access was allowed (K-21), but keeping the usable credential would make it
  a liability. Uniqueness is over live rows, so a revoked connection can be replaced.

  New on `HostAdmin`: `createConnection`, `listConnections`, `updateConnectionSecret`,
  `revokeConnection`, `openConnection`, `recordConnectionUse`. `openConnection` takes no actor
  and is not audited — the same exemption `resolveHostname` and `resolveIdentity` hold, for the
  same reason: an audit row per outbound HTTP call would drown the log that matters. Health
  (`lastOkAt`/`lastError`) is what an operator can act on instead.

  Ten new **contract** tests, so both adapters must agree — including that the credential
  appears in neither a metadata read nor the audit log, that another vertical cannot open it,
  and that revoking destroys it.

  **These methods take a `PlatformActorId`, which is a deliberate deferral, not an answer.**
  Connecting a provider is a tenant admin's act, and routing it through a platform actor is the
  defect D-31 named for `addMember`. Recorded in `docs/architecture/connections.md` §3.5; no console
  flow should be built on this signature until the question is settled with membership's.

- 113160a: **The inbound authority seam (#97): a connection is a subject.**

  A provider's callback has to write back into a scope, and it is not a person. `getScope`
  demands a `PrincipalId`, so a connector could dispatch a document and then be unable to record
  that it had — which under at-least-once delivery means a retry sends a **second** one.

  ```ts
  getConnectorScope(connectionId, scopeId): Promise<ScopeStub>;
  grantToConnection(actor, grant): Promise<void>;
  ```

  **The door inherits its narrowing.** A connection is keyed (tenant, vertical, provider), so
  `getConnectorScope` refuses another tenant's scope, another vertical's scope, and a revoked
  connection — none of it re-declared, just the key enforced where it could have been widened.

  **Authority is an ordinary permission grant**, not a second mechanism. Tuples already expire,
  tombstone on revoke (K-21), carry a proof, and appear in the permission diff. A parallel
  "allowed operations" list — the first design — would have been a second gate that only one of
  the two would show up in a review.

  **A connection is not a person, and the model now says so.** `PermissionChecker.check` takes a
  `CheckSubject` (`{ kind: 'principal' } | { kind: 'connection' }`) instead of a `PrincipalId`.
  Minting a principal per connection would have been cheaper and wrong: every audit view would
  show a `principal:` subject for something that is not one — the confusion `PlatformActorId`'s
  separate brand exists to prevent. So the tuple proof reads `connection:01J…`, the event actor
  is `{ connection }` beside the existing `{ system }`, and membership expansion is skipped for a
  connection rather than queried — it belongs to no org and holds no role, so a role carrying a
  permission cannot leak into it.

  **Breaking for custom checkers.** Any `PermissionChecker` implementation must take a
  `CheckSubject`; `asPrincipal(id)` is exported for the common case. Both built-in adapters and
  the contract suite are updated.

  Five new tests in the permission contract suite, against the real tuple checker on both
  adapters: opening the door confers nothing · a grant allows exactly what it names and proves it
  with a `connection:` tuple · no roles or memberships leak in · another tenant's or vertical's
  scope is unreachable · revoking the connection closes the door in the same act that destroys
  the credential.

- 3fb38da: **`registerConnector` — an executor that also gets a credential and sanctioned egress.**

  The existing `ExecutorHandler` receives only `HostAdmin`, which is right for the one executor
  that exists (a directory write) and insufficient for anything that talks to a provider: no
  per-tenant credential, and no way to make an HTTP call that the platform can police.

  ```ts
  registerConnector(id, eventType, handler, options?)

  interface ConnectorContext {
    admin; tenantId; scopeId; vertical;
    connection(provider): Promise<ConnectorConnection>;   // opened credential + bound fetch
  }
  ```

  **Tenant and vertical are ambient**, taken from the event's scope rather than passed in, so a
  connector cannot reach a credential another vertical connected even by accident.

  **`fetch` is bound to the connection, not to the context.** Health has to land on the right
  row by construction; an ambient `ctx.fetch` would make the runtime guess which connection a
  call belonged to, and it would guess wrong the first time a connector talked to two. The
  handler is _given_ its fetch rather than importing one — the same move `ctx.sql` makes for
  module code, and for the same reason: timeouts, egress policy and health become properties of
  the seam instead of conventions an author has to remember.

  Kept as a second registration rather than widening `ExecutorHandler`: a membership executor
  should not be handed the machinery to call the internet. Both ride the same hardened dispatch,
  journal and retry policy from #100.

  Hosts take an optional `fetch`, so a provider can be stood up in memory. That is the only way
  to exercise a connector end to end before vendor credentials exist, and it stays useful
  afterwards because a real provider will not return 503 on demand.

  Three new contract tests across both adapters: a connector receives its tenant's credential and
  records health on success; a provider error is recorded on the connection; and a tenant with
  the SKU but no connection fails the delivery visibly rather than silently doing nothing.

- 2becfd5: **Executor deliveries retry, back off, and dead-letter instead of escaping the operation.**

  `ExecutorHandler` is the only outbound seam in the system. That was fine while the only
  executor wrote to the local directory; it stops being fine the moment one makes an HTTP
  call, which is the most likely thing in the system to fail transiently.

  Three specific defects, all fixed:

  - **A throwing handler escaped `invoke()` after the transaction committed.** The caller
    was told their work failed when it had not. A delivery failure and an operation failure
    are different facts, and only the second belongs in the caller's result.
  - **A poison event wedged the queue permanently.** The scan is `ORDER BY o.id`, so the
    failing event was re-selected first on every drain and executor _N+1_ never ran while
    _N_ threw.
  - **Nothing retried on its own.** With no timer anywhere, a failed delivery was retried
    only if someone happened to invoke another operation on that same scope — and nothing
    reported that it hadn't.

  New surface:

  ```ts
  registerExecutor(id, eventType, handler, retry?: ExecutorRetryPolicy)
  drainDue(tenantId, scopeId): Promise<ExecutorDrainReport>
  executorDeadLetters(tenantId, scopeId): Promise<ExecutorDeadLetter[]>
  ```

  Retry policy is **per executor** rather than a host constant: the defaults suit a
  directory write, and a connector making an outbound call wants a longer tail.
  `_substrat_deliveries` gains `attempts` and `next_attempt_at`, added by `ALTER` on both
  adapters — the defaults read as "terminal", which is correct for every row already there.
  Consumer dispatch is untouched.

  Behavioural change worth noting: an operation can now report success while its external
  effect has not happened yet. That is the correct semantics for an outbox, and it is what
  the path was already doing silently — the difference is that failures are now recorded,
  retried, and readable instead of being thrown at whoever held the request.

  Prerequisite for the integrations hub ([`docs/architecture/connections.md`](../../docs/architecture/connections.md)).
  Scheduling `drainDue` from a cron trigger or Durable Object alarm is not included here.

### Patch Changes

- d881f75: **Correct the Scrive connector against the real API, and widen the connector fetch body.**

  The connector was written from Scrive's docs. Driving the full lifecycle against
  `api-testbed.scrive.com` exposed three things the docs left ambiguous and the docs-reading got
  wrong — exactly the "a mock encodes the author's reading of the docs" caveat cashing out:

  - **Auth is OAuth1 PLAINTEXT, not OAuth2 bearer.** The Scrive UI's "Client credentials" and
    "Token credentials" are two halves of one four-part signature, not two schemes. The
    connection secret shape becomes `{ clientId, clientSecret, tokenId, tokenSecret }`.
  - **`POST /documents/new` returns no top-level `status`** — only `get` does. The connector now
    parses mutation responses for their id and reads status from `get`, which is the right design
    regardless (don't trust a mutation's echo).
  - **`setfile` is `multipart/form-data`**, not a base64 body.

  The kernel change: `ConnectorRequestInit.body` accepts `Uint8Array` as well as `string`, because
  a real upload is binary and a string body corrupts the file. Web `fetch` accepts both, so the
  adapters pass it straight through.

  `ScriveMock` is updated to the real request encodings (OAuth1 header, form-encoded `update`,
  multipart `setfile`, exactly-one-author) so it fails a connector regression rather than passing
  a shape the real API rejects. A new opt-in `test/live.test.ts` drives the real lifecycle when
  testbed credentials are present and skips otherwise, so CI stays offline while a local run
  verifies against reality.

  Still incomplete: the write-back (needs `getConnectorScope`, now available on `HostAdmin`) and a
  poll driver. And `se_bankid`-to-sign is disabled on the testbed account, so the BankID
  round-trip is unverified.

- Updated dependencies [9c1f0bb]
- Updated dependencies [113160a]
- Updated dependencies [3fb38da]
- Updated dependencies [2becfd5]
- Updated dependencies [d881f75]
  - @substrat-run/contracts@0.10.0
  - @substrat-run/kernel@0.10.0

## 0.9.0

### Minor Changes

- 27872cc: Scopes are provisioned as `provisioning` and activated on confirmation (K-31).

  `provisionScope` wrote the directory row as `active`, so the row claimed a usable
  scope before anything had built one — and only the vertical can build one, because the
  DO class bundles the modules and lives in the vertical's deployment. The `provisioning`
  state existed in the enum for exactly this and was unused.

  `HostAdmin.activateScope` moves `provisioning → active`, through the same transition
  graph the other lifecycle moves use, so it is audited and cannot revive a suspended
  scope. `getScope` refuses anything not active, so an unconfirmed row is inert rather
  than misleading.

  `ControlPlaneClient.activateScope` is the push-mode equivalent, and the control-plane
  API gains `POST /tenants/:t/scopes/:s/activate`.

  Migrations are still attempted for a `provisioning` scope before it is refused, so the
  lazy retry and its attempt counter survive — they are the only self-healing there is
  until the reconciliation sweep exists. A scope held back by a failed migration now
  reports the migration error rather than a bare "not active".

### Patch Changes

- Updated dependencies [27872cc]
  - @substrat-run/kernel@0.9.0
  - @substrat-run/contracts@0.9.0

## 0.8.0

### Patch Changes

- @substrat-run/contracts@0.8.0
- @substrat-run/kernel@0.8.0

## 0.7.0

### Minor Changes

- c54637b: The hostname map: `hostname → (tenant, scope, vertical, surface, region)`.

  A provisioned scope had no URL, so "validate it works in production" had nowhere to
  point. `contracts/routing.ts` adds `hostnameBinding` and `routeTarget`, and `HostAdmin`
  adds `bindHostname` / `setHostnameStatus` / `listHostnames` / `resolveHostname`.

  `surface` is the correction: one hostname per scope was already wrong, because a single
  scope fronts a storefront and a back office, or a player app and a manager console.

  `region` sits on the binding rather than in a router deployed per jurisdiction, because
  Cloudflare's Regional Services is configured per hostname — residency is one more
  column, not a second topology.

  Bindings have a lifecycle (`pending` → `verifying` → `active`, or `failed` with a note),
  since a custom domain is DNS validation and certificate issuance rather than a string
  somebody sets. Only `active` resolves. `resolveHostname` takes no actor and is not
  logged — the machine-path carve-out `resolveIdentity` already has — and does not
  re-check suspension, which `getScope` owns.

  Additive on every published surface: new schemas, new `HostAdmin` methods, new tables.
  Nothing existing changed shape.

- 33fb5dd: Verticals can serve more than one tenant: the router's side of K-26, plus K-27.

  `@substrat-run/kernel` exports **`readRoutedNode`**, which reads the `(tenant, scope,
surface)` a router asserted in `x-substrat-*` headers and decides whether to trust it.
  Three outcomes, kept distinct: `null` when no router fronted the request (a standalone
  deploy substitutes its own node), a throw when the assertion is present but unsigned,
  incomplete or malformed, and the node when it is good. Collapsing the middle case into
  `null` would let a forged assertion fall through to whatever the caller does for
  "unrouted".

  Trust comes from a shared secret, compared in constant time. K-26's real boundary is
  that vertical workers have no public route — but that is a deployment fact and
  `workers.dev` is on by default, so the secret is what makes the boundary hold in code
  when the configuration slips.

  `@substrat-run/adapter-cloudflare` adds a **`/routing` subpath export** with
  `createRouteResolver`: hostname → route target over the control-plane DO, and nothing
  else. The package root re-exports the scope-DO class, which a router must not carry —
  it resolves a name and forwards, and should not be able to open a scope at all.

  `@substrat-run/contracts` now **normalizes hostnames to lower case** in the schema.
  DNS is case-insensitive, so storing `ACME.example.com` and `acme.example.com` as two
  rows would let two scopes each hold "the same" hostname and let a request resolve to
  whichever casing it arrived in.

  Additive: new exports and a new subpath. Nothing existing changed shape.

### Patch Changes

- ad89a9d: Fix: the router built one Durable Object stub and reused it across requests.

  A DO stub is an I/O object owned by the request that created it, so reusing one
  throws `Cannot perform I/O on behalf of a different request`. The first request after
  each cold start succeeded and every request after it returned 1101 — which is why
  nothing caught it before production: every test sent a single request.

  `createRouteResolver` now creates the stub inside the returned closure, per call, and
  the router no longer memoises the resolver. Only the namespace binding may be held
  across requests; nothing derived from one may be.

  `CloudflareScopeHost` has the same shape and is safe only because every worker
  rebuilds it per request. That requirement is now stated on the constructor.

- Updated dependencies [c54637b]
- Updated dependencies [8c48c93]
- Updated dependencies [33fb5dd]
  - @substrat-run/contracts@0.7.0
  - @substrat-run/kernel@0.7.0

## 0.6.0

### Patch Changes

- @substrat-run/contracts@0.6.0
- @substrat-run/kernel@0.6.0

## 0.5.0

### Patch Changes

- @substrat-run/contracts@0.5.0
- @substrat-run/kernel@0.5.0

## 0.4.0

### Minor Changes

- 6900431: The directory becomes readable, and gets an HTTP surface.

  **New package: `@substrat-run/control-plane-api`** (AGPL-3.0-only + commercial,
  like the kernel it sits on). One Hono router over `HostAdmin` — the audited
  control-plane transport. Web-standard only, so the same router mounts in a Worker
  holding the `controlPlane` binding or behind a Node server. It is not module code:
  it never receives a `ctx` and never runs in a scope's serialization domain.

  **`HostAdmin` gains a read side.** The write side was complete; nothing could
  enumerate what it had written.

  - `listScopes(filter?)` / `getScopeRecord(tenantId, scopeId)` — the scope
    inventory §3.2 always claimed the directory was. `getScopeRecord` cross-checks
    the pair and returns `undefined` for another tenant's scope, the same
    fail-closed rule `getScope` applies (K-3).
  - `listRoles(filter?)` — roles were writable and not enumerable since the
    permission model shipped. Returns `TenantRole` (a `RoleDefinition` plus its
    tenant).
  - `auditLog(filter?)` widens: filter by scope, actor, action or time; `limit`,
    `cursor` and `order`. The cursor is the entry's own ULID — order is
    chronological, so a page carries its own continuation. **The default order is
    unchanged** (oldest first), so existing callers do not shift.

  **The `scope` contract is now enforced rather than aspirational.** It described
  `slug`/`kind`/`name`/`parentScopeId` and was parsed by nothing while the table had
  none of those columns. Every read now parses through it, and `Scope` gains
  `vertical`.

  **`ProvisionScopeInput` extends additively** — `slug`, `kind`, `name`, `vertical`
  are optional with behaviour-preserving defaults, so existing callers are
  untouched. An unnamed scope's slug defaults to its lowercased id (a ULID
  lowercases into a valid slug, so it is valid and unique by construction).

  **`schemaVersion` and `vertical` stop being placeholders.** Both shipped as
  columns written by nothing — `schemaVersion` was always `'0'`, `vertical` always
  `null`. `schemaVersion` is now the applied-migration count; `vertical` is stamped
  onto audit targets for scope-lifecycle actions.

  **Directory schema change, applied in place by both adapters.** The `scopes` table
  gains `parent_scope_id`/`slug`/`kind`/`name`/`vertical`, plus a unique index on
  `(tenant_id, slug)` and one on `tenants(slug)`. The directory is not a module and
  has no `SqlMigration[]` journal, so each adapter upgrades on open: add the columns,
  backfill legacy rows to the same defaults `resolveScopeRecord` applies, then create
  the unique indexes **after** the backfill (a unique index over NULL slugs would
  permit the duplicates it exists to forbid). No action is required of callers; an
  existing directory opens and migrates itself.

  **Slug uniqueness is now enforced**, which it never was despite the contract saying
  "unique within tenant". `createTenant` and `provisionScope` fail closed on a
  collision rather than reporting a silent no-op — `INSERT OR IGNORE` would have
  swallowed a colliding-slug-different-id create and reported it as idempotent.

### Patch Changes

- Updated dependencies [6900431]
  - @substrat-run/contracts@0.4.0
  - @substrat-run/kernel@0.4.0

## 0.3.0

### Minor Changes

- 5dd4085: Zod 4, and `contracts` re-exports `z` — closing a live from-scratch trap

  **The trap.** The published packages depend on `zod ^3.25.0` while `pnpm add zod`
  — which getting-started told users to run — installs Zod 4. pnpm resolves both:
  Zod 3 nested for our packages, Zod 4 for the user. Two copies, both "correct".
  Zod schemas do not compose across majors, so the moment a user wrote the pattern
  CLAUDE.md mandates ("operation inputs go through Zod schemas at the boundary")
  composing a contracts schema into their own —
  `z.object({ facility: entityRef, unitPrice: money })`
  — it failed at RUNTIME with `Invalid element at key "facility": expected a Zod
schema`, an error pointing nowhere near the cause. Not an exotic pattern: it is
  what `engines/workorder` itself does (`unitPrice: money`, `facility: entityRef`),
  so anyone copying the reference hit it immediately. Found by building a vertical
  from scratch against the published packages — the flow the docs describe and
  nobody had walked.

  **Two fixes, because they solve different halves.**

  1. **Zod 4 everywhere.** Aligns with what the ecosystem installs by default, so a
     user who reaches for `zod` gets our major. No code changes were needed — the
     schema subset in use (`z.object`, `.regex`, `.brand`, `.min`, `.optional`,
     `z.infer`) is stable across the major, and the one `z.record` was already the
     2-arg form Zod 4 requires. Build, typecheck, and the full suite pass unchanged.
  2. **`contracts` re-exports `z`.** The durable half: importing `z` from
     `@substrat-run/contracts` means the consumer never installs zod at all, so the
     versions cannot diverge. Fix 1 makes the trap dormant; fix 2 keeps it dormant
     when Zod 5 ships.

  `zod` is dropped from the getting-started install line; docs and the `substrat`
  skill both import `z` from contracts.

  **Breaking for consumers on Zod 3** — deliberately taken now, while there are
  effectively none, rather than later when there are.

  **Still open:** making `zod` a `peerDependency`. Contracts' schemas are part of
  its public API — consumers are meant to compose them, so their copy must be ours
  — which is textbook peer. As a plain dependency it nests silently instead of
  failing at install. Left as a separate call.

### Patch Changes

- Updated dependencies [5dd4085]
  - @substrat-run/contracts@0.3.0
  - @substrat-run/kernel@0.3.0

## 0.2.1

### Patch Changes

- db77d8c: `HostAdmin` is now asynchronous

  Every `HostAdmin` method returns a `Promise` — writes (`createTenant`,
  `setTenantStatus`, the scope-lifecycle transitions, `defineRole`/`assignRole`/
  `grant`/`grantToOrg`/`addMember`, `grantEntitlement`/`revokeEntitlement`,
  `linkIdentity`) and reads (`getTenant`, `listTenants`, `listEntitlements`,
  `auditLog`, `resolveIdentity`) alike. `registerModule`/`defineOperation` stay
  synchronous (code-time bookkeeping); `getScope`/`provisionScope` were already async.

  Why: the pure adapter's synchronous admin worked only because it is in-process.
  The Cloudflare adapter (D-14) proved a durable/remote control plane — a Durable
  Object — cannot be synchronous, so the second adapter forced the interface to
  evolve. This is the two-adapter discipline doing its job. Callers now `await`
  admin calls; adapter-sqlite's methods present their synchronous SQLite work as
  Promises. Behavior, error messages, and every contract assertion are unchanged.

- ffe3be1: Cloudflare adapter: durable control plane

  The coordinator's directory is now durable. `ControlPlaneDO` grew from the two-table
  checker slice into the full directory — tenants, scopes, entitlements, the admin
  audit log, identities, roles, and tenant-level tuples all in its SQLite (DDL and
  error messages ported verbatim from the pure adapter). `CloudflareScopeHost` is now
  a thin async router: it dropped the six in-memory directory maps and the
  enqueue/drain machinery, and `await`s RPCs to the DO for every admin mutation,
  lifecycle check, and read. It keeps only code-time registration bookkeeping in
  memory and still routes scope-level tuples to the owning ScopeDO. The control plane
  now survives a coordinator restart — the prerequisite for a stateless production
  Worker. Both contract suites stay green (CF 43+1 skip, adapter-sqlite 50).

- 4ba235e: Cloudflare Durable-Object adapter — milestone 1: contract suites green in workerd

  The second adapter (D-14) now runs the **shared** contract suites against **real
  Durable Objects** in workerd. One scope = one SQLite-backed `ScopeDO`; operations
  run inside `ctx.storage.transaction(async …)` (the DO analogue of the pure
  adapter's `BEGIN IMMEDIATE … COMMIT/ROLLBACK`), with per-scope serialization,
  lazy migrations-on-wake, guards, entity links, and the outbox→consumer dispatch
  loop. `scopeHostContractSuite` + `permissionContractSuite` pass unchanged (43
  pass, 1 skip); the pure-SQLite adapter stays green.

  - **contract-tests**: handlers extracted into an importable `modules.ts` so a DO
    can bundle them (a DO cannot execute closures created in another isolate);
    assertions unchanged. New `supportsRuntimeRegistration` capability flag — the
    one dynamic-late-registration test is skipped on adapters whose module set is
    code-time (CF), since a deployed DO bundle cannot gain code at runtime.
  - **kernel**: `ulid()` is now **monotonic** within a process (ULID spec's
    monotonic factory) — two ids minted in the same millisecond sort in creation
    order, making the audit log's and outbox's "ULID order is chronological"
    invariant actually hold. Fixes a latent same-millisecond ordering flake.

  Milestone-1 limitation, deliberately scoped: `HostAdmin` is a **synchronous**
  interface, which cannot be backed by an async Durable Object — so the coordinator
  holds the directory (tenants/scopes/entitlements/audit/identities/roles) in
  memory and forwards only the cross-DO subset (roles + tenant tuples) to a
  `ControlPlaneDO`. Making the control plane durable needs an async admin surface —
  a contract evolution the second adapter surfaced (exactly what D-14 is for), and
  the next step before deploying a real vertical.

- Updated dependencies [db77d8c]
- Updated dependencies [4ba235e]
- Updated dependencies [d929987]
- Updated dependencies [f717014]
- Updated dependencies [6393a8e]
- Updated dependencies [2dd4175]
  - @substrat-run/kernel@0.2.1
  - @substrat-run/contracts@0.2.1
