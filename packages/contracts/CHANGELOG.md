# @substrat-run/contracts

## 0.291.0

### Minor Changes

- da86dc0: A rollback whose route back is refused after the facet's seal answers `conflict` with the reason `facet_route_refused`; a scope's move state says why (`routeBack`), and shows the route's last move by the scope's own wake (`lastWakeRoute`).

## 0.290.0

### Minor Changes

- 2d63b53: A directory copy that reads tables by reference carries a verdict (each table's rows at the copy's instant against the rows it holds), a copy missing a referred row is refused rather than stored, and staff read the last copy's verdict and the faults filed against it at `GET /directory/backups/reference`.
- 534597b: A platform-owned app's installs are copied before a release that changes their database, in every team, up to 20 a promote and inside one request's budget of time and pages (K-79, amended). Copies that run out of it part way are counted with the installs that get none. Past that, and for a listed app's installs or an earlier major's, which get no copy, such a release is refused (`pre_promote_no_copy`, counts only) until a person acknowledges how many installs in how many teams go without one: `acknowledge.noCopy`, `substrat promote --no-copy <installs>:<teams>`. It needs a current review, is taken only from a person's sign-in, asks again when a count grows, and the answer (`noCopyTaken`) and the audit row record it.
- 22e6418: A version records which platform packages it was built with (`kernel`, `adapter-cloudflare`, `vertical-host`, `contracts`), as resolved at push and beside the version's origin. `substrat push` sends the installed versions, the platform's own build sends what it resolved in its workspace, and the control plane reads the list as data: names from a fixed list, a version's shape, anything else read as absent. A version that recorded none reads `unknown`. Older clients keep working.
- 947427e: A region's app env carries one plain value, `SUBSTRAT_REGION_UNAVAILABLE`, naming what that region does not offer (`ai`, `files`, `mail`, `telemetry`), and `regionLacks(env, what)` reads it, so a host that meets the missing binding can say so. The bindings themselves stay absent. A script on Cloudflare never has the value.

### Patch Changes

- 22eb489: A skipped schedule run says why it was skipped, each run by its own reason (`ScheduleRunReport.runs[].reason`), and names the full platform-request queue only for a purge deferred because it was full; a skip no reason covers writes no row. The sweeper's schedule reports have a room of their own: a scope whose module intents fill `MAX_PENDING_PLATFORM_REQUESTS` still reports how its schedules ran, and the reports no longer take places a module intent needs (`MODULE_INTENT_ROOM_SQL`, one count for both hosts). A scheduled pass's `purgeRequests` counts only the module intents its purges enqueued, not the deliveries their events route, which have a room of their own. Routed rows are told apart by more than the requester: the module count leaves out a row only when it carries the routing's requester and a `connector:` kind, and a module may not take the routing's name as its id (`assertModuleIdNotReserved`, on both hosts).

## 0.289.0

### Minor Changes

- c8e76dd: The control plane says which of the platform's switches are on (`SCOPE_FACETS`, `ROUTES_FACETS`, `PLATFORM_HOST`) with every request to the build service, and a build service whose own part company refuses the build of an app that declares what the differing switch decides (supervised scopes, the routes facet or the platform's host), and no other build, with the operator's instruction in the log and a sentence that tells the author it is the platform's setting. Before, it refused such an app in words that told its author to remove a declaration. The entry's refusal now says that a build service not set for it is the platform's setting. A control plane or build service from before changes nothing.
- f10ebe8: A scope move's state read says how far a move under way has come: its phase (waiting, copying, loading, checking, sealed), the try and the copy within it, the pages, change batches and load steps done, when it last read the scope and when the scope last emitted an event. It also says whether a wake runs it now, a rollback holds the scope, or it is between wakes. It reads only what the move and the scope keep anyway, and a reader takes a phase it does not know as `unknown` and leaves out a progress of another shape, so the read in front of a rollback never fails on it.
- 6fe27cc: A declared lifecycle edge may be performed by a registered event consumer: `onEvent` on a state, checked against the event types the module consumes (#3824)
- c520326: A promote that would take no safety copy of an install, because the install's script serves a copy carried away, is refused with nothing changed until a person names those installs (K-79, amended). The refusal (`pre_promote_copy_skipped`) lists every such install and why; `acknowledge.copySkipped` (`substrat promote --copy-skipped <id,…>`) names them, needs a current review, is taken only from a person's sign-in, and is recorded with the promote's acknowledgements. An install it does not name refuses again, and `withoutCopy` does not stand in for it.

### Patch Changes

- efec327: The routes the control plane calls that make several scope calls, run the app's own function or reach no scope method (the delivery broker's dead letter and queue and their moves, the owner seat's claim link and hand-over, a preview's recorded service accounts, a platform contract, a connector's invoke, a snapshot, a staff read, provision, environment seat, reconcile, the attachment sweep, a person's erasure, a scope's move into a facet with its withdrawal and rollback, a member's invitation, another app's events delivered, a scope's connector grants, the outbox prune, the delivery refill and a copy's carried service accounts) ask for the platform's verified caller when the signed platform switch is on. Off, which is the default, they answer as before. With the switch on and no platform keys, the app's log says so once. With the switch on, a nonce store that fails on one of these routes is answered as the store's fault (503, which the control plane resends) rather than as a refused caller; every other route is served as before.

## 0.288.1

### Patch Changes

- 9855f17: A path is judged in one normal form. A credential binding that names paths admits a path only if it stays inside them as written and once normalised (percent-decoding repeated to a fixed bound, a backslash read as a slash, `;` parameters stripped, dot segments resolved), each reading of the path compared with the same reading of the bound path; a bound path that does not settle admits only a path written the same way under it. A binding that names none is unchanged. The invocation log decodes a path to the same bound before it redacts, and leaves out the segments past one that does not settle. The normal form is `@substrat-run/contracts/path-normal-form`.
- 7db3541: The routes dispatcher judges a request path in one normal form, the one the router matches: escapes decoded, empty and dot segments collapsed, in any letter case. A path whose escapes do not decode is the platform's.
- 93ffb1b: A route that runs in its facet can read from the platform: `door.platform` makes `listBindings`, `listOwnConnections`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress` through the door handle, for the handle's tenant and the routed scope, with no credential. An older host answers that the call is not available. The refusal at build now points at `door.platform`.

  A checkout's return urls are at most 5000 characters, as Stripe's Checkout Session holds them, and a unit amount at most 32, so no free string in the handle's call schemas is unbounded.

## 0.288.0

### Minor Changes

- 9b3aad2: A scope move into a facet no longer tries for ever. A move whose target would not fit one object (1.8 times the scope's database size, against the object limit) is refused when asked, as `too-large` with the figures, and stopped if its wake finds it over the limit. A move that failed three tries that copied stops by itself, and a try that copied nothing does not count. A stopped move keeps the scope whole and served by its own object, with no copy left in the facet. Its registration says why, with the scope's rows and size, and what a person can do. The wave's progress shows it as `stopped`, and asking again starts the count afresh.

### Patch Changes

- 4cc6657: The cost rollup no longer loses a whole day, or a row, when Cloudflare answers a name as an empty string (an R2 bucket or action, a script, namespace, object, or container application or instance): it is counted in the platform's own share under `(account)` or `(unnamed)`. An empty bucket, script, object or container name is the platform's own; an unnamed R2 action keeps its bucket's attribution, as class A. Every dataset's first page now has no lower bound, so an empty name is not left out.
- 2d0d332: A scope move's withdrawal is decided against the move's seal, its one point of no return. Before the seal a withdrawal wins, with the move under way too, and the scope stays in its own object. From the seal on it is refused as `sealed`: the move finishes, and a rollback is the way back. A withdrawal answers what happens.

## 0.287.0

### Minor Changes

- 0d97032: A promote or rollback, a release into an earlier major and an environment serve to a version without the supervisor class (`SupervisedScopeDO`) are refused with 409 while installs of the app live in facets, are moving into or out of one, or cannot be read; the CLI and the dashboard's rollback say so.

## 0.286.0

### Minor Changes

- 2bf8145: An app-defined connector may declare both `oauth` and `webhook` (#5269): its signing secret is the one required field besides the access token. The consent round keeps the signing secret when it renews a connection, a typed secret keeps the round's token, and neither write takes the other half from its own input. Behind the existing switches, which are off.

## 0.285.0

### Minor Changes

- 127da4e: Uploads carry the delegation mark on both hosts, as reads do (#4315). Uploads to a customer's own storage (#4315): caps on starts per person (60 a minute, 1 000 an hour, in a scope) and per install (5 000 an hour, with one person's share across the install at 1 000), answered `rate_limited`, and the MCP mount withholds an answer carrying an upload proof as it does a read proof. The per-session ceiling is reserved when the proof is written, and complete has one, and it holds for the whole session. The typed-host sender for uploads is built whenever `SOURCE_ITEM_UPLOAD` is on. The switch `SOURCE_ITEM_UPLOAD` stays off.

## 0.284.0

### Minor Changes

- 79a0e80: A peer call can name the contract it uses and one of its members instead of the app (`door.peerAs(c, { contract }, member, input)`): the directory resolves it through the install's binding for that contract and maps the member to the operation the bound install offers it through. The local broker, `devDelegate` and `substrat serve --peer` resolve it the same way. An entry may keep refresh tokens when its model uses a contract, with no app in `substrat.dependencies`.
- 24578bc: The platform signs uploads to a connection's storage (#4315): a SigV4 signer in contracts, held to AWS's test vectors; the five storage calls an upload makes, made by the platform to the connection's typed host through `sendToTypedHost`, the one path the header check takes too; and `presign.signing`, which names the key's fields (`injectAs: { as: 'sigv4' }`) in place of upload code. A connector's `upload` hooks are refused. Behind `SOURCE_ITEM_UPLOAD`, set in no environment.
- 666646d: The tenant's door to choose read or read-write for a bound folder (#4315, source-item-presign.md §11 Q3 and Q4): `GET`/`PUT /tenants/:tenantId/connections/:id/bindings/:scopeId/mode` (`readSourceBindingMode`, `setSourceBindingMode`), served only where `SOURCE_ITEM_UPLOAD=on`. It writes the stored `vc:mode:<scopeId>` choice, refuses a provider that cannot upload (`source_presign_unsupported`), lets only the holder of a connection shared with the scope (D-99) allow uploads while anyone permitted may switch back to read, audits each change as a binding change with the new optional `mode` field and the person who asked (required), and on a switch back to read writes `read` first, then calls the `abortOpenUploads` seam. Contracts add `sourceBindingModeView` (with the folder uploads go to) and `sourceBindingModeChange`. The dashboard shows the choice on the connection's page, naming the folder and stating the overwrite window of a server without conditional writes, asks before switching back to read, changes it behind `dashboard:manage-integrations`, and reads a mode change in the audit log as that rather than as a bind.
- 3ecd905: A retention for store scripts, switched off (D-101): with `STORE_SCRIPT_RETENTION=delete` the control plane's scheduled pass deletes a (driver, app) store script once its app has nothing left (`storeScriptDeleteRefusal`): never while production or an earlier major serves the app, any scope of it is not reaped, a named environment exists, a backup of a scope the directory names can still be restored, or its backups cannot be read, and only once nothing has held it for 30 days. The window is a directory record (`store_script_quiet`, `HostAdmin.noteStoreScriptQuiet` / `clearStoreScriptQuiet` / `storeScriptQuiet`) that every push and serve clears under the driver's shared hold, and every provision, import, fork, restore, preview delete and reap of a scope of the app clears under the app's shared hold (`withStoreAppHold`, `storeAppHoldKey`; `clearStoreScriptQuiet` takes `{ vertical }` too), so a scope that comes and goes between two passes restarts the window; the delete runs under the driver's and the app's exclusive holds and is audited as `deleteStoreScript` (`HostAdmin.recordStoreScriptDeleted`). `report` only reads and logs what holds each script.

### Patch Changes

- b3bb51f: A host takes `beforeConnectionsEnd`, work done as a connection just before it ends: run before a revoke, before a team turns `deleting` and before a scope is archived, outside any transaction, bounded in time, and never able to stop the change. The control plane uses it, with uploads switched on, to abort the open uploads it started in a customer's storage (`endSourceUploads`), and an unbind does the same for its scope first. A team's delete and an archive run it only when the directory will admit them, and an archive runs it for each child archived with it too. An upload it could not abort is settled `source_disconnected` and left to the customer's lifecycle rule, and the expiry clean-up stops retrying an upload whose binding or scope stays gone after three alarms (`left` in its report). A switch of a folder to read now aborts its open uploads too, after `read` is written, keeping one the storage refused for the alarm to retry. Only the person who connected a team connection may let an app upload to it, whether it is shared with the app or bound there by an every-install landing; an app's own connection keeps the app's integrations key as the rule.

## 0.283.0

### Minor Changes

- ce347d4: A connector's `dispatch` call may carry its credential's binding (`credentialBinding`), and a failed answer may carry what it landed before it failed (`land`), so a lookup placed on a connector's own script leaves the same rows and the same error as it does in process (D-73's Bolagsverket pilot, #3377). The control plane sends Bolagsverket's lookup to its script only behind `CONNECTOR_DISPATCH_HOP`, and times it both ways behind `CONNECTOR_HOP_TIMING`; neither is set in any environment.
- 1d32913: An app-defined connector may declare `oauth`: the platform runs its consent round (PKCE, one exact redirect address on the control plane, the connect state naming the person and the scope) and renews its token before injecting it, one renewal per connection at a time. Behind `APP_CONNECTOR_OAUTH`, set in no environment (#4806).
- 2e9f3c8: A container job declares `maxConcurrent` (1 to 50, five when it names none): a pass with no free slot in its scope waits without an attempt. Every job drive seats the job keys its modules declare before a pass runs, so a scope that gained a job on a promote no longer refuses its passes until it is reconciled (#3823, K-86).
- 86114f7: An entity can need a second key (K-85). `ctx.requireKey(entity, key)` marks it, and `ctx.releaseKey(entity, key)` takes the mark away; only a caller holding the key on the entity may do either. A check of any key on the entity, or on anything beneath it, then also needs the marked key on the marked entity, and a refusal names that key (`requires` on the decision). `ctx.relink` refuses to move anything off a marked part for a caller who does not hold the mark's key, whatever the operation checked. `ctx.page`, `ctx.search`, the scope-wide history walks, the attachment routes and search, and live reads leave out what is beneath a mark the caller does not pass, and `ctx.grantedEntities` answers `incomplete` with the reason `requirement` instead of `all`. An entity with no mark above it, and a scope with none, behave as before. `entityRequirementContractSuite` holds both adapters to it.
- 79daa62: Suspending an app turns its machine client off at its team auth-server, and the same client is on again whenever the app is live again (an unsuspend, or a restore after an archive made while it was suspended), with the same id and secret: nothing is deleted or registered anew. The suspend happens even when the auth-server cannot be reached, or it or its team is not active; it then answers 502 and the same request repeated finishes the client. A client an operator had disabled stays disabled after the resume. New issuer verb `PATCH /internal/machine-client` (`machineClientPause`).
- 8d3530d: Staff can call a read an app declares it serves to staff (#4737). An app names each one in `staffReads` on `mountPlatformSurface`. A read gets no `env` and no host, only the scope's read-only console (`sql`), so it cannot write through what it is handed. `sql` refuses what the console hides (`hiddenQueryRefusal`) and takes bound values (`scopeQueryParams`, on both hosts' `introspectScopeQuery`), so a value staff gave is never read as SQL. It is served at `GET /internal/staff-read/<name>` and listed at `GET /internal/staff-reads`. The control plane serves it at `GET /tenants/:tenantId/scopes/:scopeId/staff-reads/:name`. Only staff may call it. The control plane checks that the scope belongs to the tenant, and asks only at that one route, so no other `/internal/*` route can be reached through it. It bounds the time to 30 s and the answer to 1 MiB, holds back any answer that contains the platform credential, and writes an `appStaffRead` access-log row naming the staff member before the app is asked, then a second row with the outcome (`VerticalClient.staffRead`, contracts' `staffReadName` and bounds).
- 97e5d08: #4379: once a tenant is reaped, its own studio workspace is deleted too: every project's hosted repositories, sandboxes, chats and build records, with each project's conversation record deleted 30 days later. Never while the tenant is still deleting and can be restored. The builder checks with the control plane that the tenant is reaped and refuses anything else, refuses while a turn or a build runs, and the control plane retries until it is done; a team's own GitHub repository is never deleted. Staff can list what would go first with `GET /tenants/:tenantId/studio-workspace`.

### Patch Changes

- b50cd80: Registering an app refuses a slug whose Cloudflare script names another slug, registered now or before, already derives, so every script name belongs to one app.

## 0.282.0

### Minor Changes

- ed1a82f: An app-defined connector may declare a webhook (`webhook: { scheme: 'github' | 'slack-v0', secretField, handle }`): the platform verifies the provider's call with a secret the app's code never reads, bounds its size (and, for `slack-v0`, its age), answers a repeat it still remembers without running it (up to a day for `github`, ten minutes for `slack-v0`, the last 500 per connection, so a landing must be safe to repeat), answers the provider and only then hands the app the verified delivery, landing what it answers per scope. Behind `CONNECTOR_WEBHOOKS`, off in every environment (#4806, D-100).
- 4523e1f: A tenant's connection can be shared with named scopes of its app (#4823, D-99): `PUT /tenants/:tenantId/connections/:id/shares/:scopeId` (only by the person who connected it), `DELETE` to take a scope off, `GET …/shares` to read the list, and `shareConnectionScope`, `unshareConnectionScope` and `listConnectionShares` on the client. A scope on the list binds the connection through its own on-request landing with its own options, as it binds a connection of its own, and the bindings read with `connections: true` answers it under `shared`, label and status only. A scope off the list is answered as if the connection did not exist. Taking a scope off ends its use at once: its landing key and binding are taken back there, and what it landed stays. Each change is a `shareConnectionScope` audit row (`HostAdmin.recordConnectionShareChange`). Nothing is shared by default, and an every-install landing is unchanged.
- e8a1f15: A schedule that was not due leaves no sweep-run row. A pass that ran nothing and failed nothing queued one `skipped` row per schedule per scope, and the directory stored each with its indexes. Only a run, a failure, a schedule switched off or held (now with its reason in the row), a bound connector with no sweeper and a freshness verdict that never landed are recorded now, plus one `skipped` schedule row about every ten minutes per scope so the dashboard still sees its sweeper (`schedulePulseDue`). The control plane drops a reason-less `skipped` schedule row from an older package, keeping that pulse. A scope's schedule-state row is written only when its time, status or call changed.
- 035cd88: A release of a listed plugin that grows what the install review shows is ranked major, so a promote within its major is refused and the admin sees the widening at the move to a new major (D-84, #3615; owner question Q5 stays open and this is its recommendation). `pluginWidening` compares the manifest fields the review is computed from (`INSTALL_REVIEW_SOURCES`, which `InstallReviewFacts` is held to by its type) rather than a list of its own, so a standing grant added to a connector, a dropped `credential: 'injected'`, a public read, a registry export or an issuer scope each count. `classify` takes the version's stored manifest beside the three artifacts (`Artifacts.manifest`); a caller that holds none ranks as before, and an app is judged when either side's model says `plugin: true`. A base version that recorded a manifest but no artifacts (pushed before they were kept, or while private) has its manifest compared with the head's on its own instead of not being judged at all; a base with neither is refused as not judgeable when the head is a plugin. A plugin that drops a declared `outbound` list (an empty one included) is ranked major too, since an undeclared list leaves egress unenforced; and a head with no readable manifest over a plugin base that recorded no artifacts is refused rather than passed.
- 4454e00: The first half of uploads straight to the customer's own storage (#4315), with nothing that calls them yet. An app declares `sourceWrites` and opens an upload session in an operation with `ctx.sourceItems.mintUpload`, then proves each later step with `ctx.sourceItems.continueUpload`; both hosts record it in two new spine tables, `_substrat_source_uploads` (one audit row per upload, kept 90 days, never a name or a key) and `_substrat_source_upload_proofs`. Contracts add the provider's upload limits and the `upload` connector declaration, the 16 MiB single-`PUT`-or-parts plan, the key the platform builds and the `rename` rule's name, the single-`PUT` and part link checks, the upload refusal reasons, and a connected folder's mode (`read` unless the tenant chooses `read-write`). `PERMISSIONS.md` shows an app's source uploads.
- ac5928e: Uploads straight to the customer's own storage, end to end, behind a switch that is off (#4315). A connector may declare `upload` beside `presign` (its provider's limits, whether it honours conditional writes, and one hook per S3 step: start, parts, status, complete, abort), carried as the new `upload` connector-call role. Host code moves an upload on with `uploadSourceItem`; the platform redeems each step's proof with the app's deployment, builds the key from the bound folder, refuses a folder connected read-only, judges every link it hands back with the headers the browser must send, resumes from what the storage says arrived, completes from ListParts with `If-None-Match: *` where the server takes it (and on a server without conditional writes plans every upload as parts, so nothing reaches the name before its last look), and lands the file through the binding's operation as `content: 'at-source'`. An upload the browser never finishes is aborted from its connection's own alarm; nothing the platform did not record is touched, and no finished file is ever deleted.
- 01e4e7e: K-64 (#4187): a deployment's capability record names the platform host build its upload carried (`platformHost`), the directory answers it by script (`deploymentPlatformHostOf`, `createDeploymentHostReader`), and the router reads it to decide whether a store proof's confirmation came from platform code, for the apps `STORE_PROOF_ATTESTED` names (off by default).

### Patch Changes

- a5ad15a: K-63: a call to an app's people master reaches only the install the tenant bound as its master. The `PEOPLE_MASTER_BINDING` switch and the answer by name it fell back to are removed: the directory, the routing read model and the drain refuse an unbound master (`master-unbound`) on every host, and a directory's peer answers published before this are computed again once. A promote now binds the people master as the install step does, whatever `PEOPLE_BINDING_BACKFILL` says; that switch gates only the staff backfill's writes.

## 0.281.0

### Minor Changes

- 6eb82da: An app's Settings tab lists the outside apps that may call its API for a person who signs in, edited by whoever may change the app's sign-in settings. The dashboard registers the app's API at its team auth-server beside its MCP endpoint, and delivers the list there, only when that auth-server says it enforces the list and the person's consent; an older one gets the MCP endpoint alone, and the list applies once it is updated. A configure through the control plane now answers what the instance says it enforces (`enforces`), and a configure with no entries only asks.
- 103d2e7: Reads at the customer's storage (#4315), behind the switch that is off: one person's hourly share of an install (600 read links, 300 `process` calls) is also counted across every scope of the install when a proof is redeemed, so a person in many scopes cannot use up the install's hour alone. `SourceReadRelayOptions.withinPersonCap` asks it; over it the answer is `rate_limited`.

### Patch Changes

- d837ebc: #4137: seating a role at a scope whose type does not declare it is refused with `reason: role_not_on_scope_type` (`ROLE_NOT_ON_SCOPE_TYPE`, `roleNotOnScopeType` in the kernel), on both hosts. `/internal/reconcile` answers name the version the deployment runs (`x-substrat-running-version`, from `SUBSTRAT_VERSION_ID`). A `provision-reconcile` intent refused for that reason by a deployment stating it runs the due version now ends on its first attempt instead of retrying a hundred times; its error quotes the app's refusal as one capped line. A refusal from a deployment on another version, or one that names none, is retried as before. A reconcile run from the tenant's alarm stops for the same reason instead of backing off. Any other refusal still retries. The failed intent records `{ outcome: 'cannot-reconcile', versionId, reason }`, so the scope does not ask again on that version; the next promote asks afresh.

## 0.280.0

### Minor Changes

- 39f9424: #4395: a vertical's API is an OAuth resource of its own, `apiResourceOf(origin)` (`https://<host>/api`). On a team auth-server a vertical admits a bearer whose `aud` is its own API resource on every route, and refuses one naming another app's, whoever it was issued to (`apiResourceOf` in `oidcAuthProvider`, passed by `oidcRpAuthProvider`). `OUTSIDE_CLIENTS_CONFIG_PREFIX` names the delivered list of outside apps a tenant lets reach its API.
- 6d2532f: A connection's grant can name one entity of the scope instead of the whole scope (#4857): the connection holds the key on that entity and what lies beneath it, by the walk a person's narrowed grant takes, and is refused everywhere else in the scope. The entity's existence is not checked. A grant without an entity means what it did. The directory records a narrowed grant in a table of its own, which older code never reads, so a rollback cannot deliver it as a scope-wide grant, and a reconcile takes off a narrowed key no record holds any more. A scope binds its own connection on one entity through a route of its own, `/internal/connections/bind-entity` (`bindConnectionOnEntity`), which an older platform answers 404 with nothing granted; the scope-wide bind refuses an entity rather than dropping it. The checks before a bind, a sweep or a write-back no longer count a key on one entity as held on the scope.
- 741077c: A `decide` reply that reports no token usage is no longer free: its line counts the request bytes sent (`unit: 'request-byte'`) and is priced as an estimate, as `transcribe` prices audio. `scriptedDecisionBinding` moves to `@substrat-run/vertical-host/model/testing`, so a production entry cannot wire it in.
- 0a8ebea: D-88: a team held at the serving ceiling has its background work wait as a paused team's does. `HostAdmin.backgroundHoldOf` reads the tenant's own row for the later of its pause and its hold, in one read, and the schedule pass, the connector sweeps and inbound mail's delivery skip the tenant through it, leaving the work due. The platform-request drain reads the same while `BILLING_ALLOWANCE_PAUSE` or `BILLING_SERVING_CEILING` is on. A hosted app's scopes are delivered the hold with their lifecycle (`ScopeLifecycle.heldUntil`, moved with the tenant's revision), which holds their background doors and refuses no write. With both switches off nothing is held and nothing extra is read.
- af4c31f: Short-lived read links to one file kept at the customer's own storage (#4315), behind a switch that is off. An app declares `sourceReads` and mints a single-use proof in an operation with `ctx.sourceItems.mintRead`, recorded in a new `_substrat_source_reads` spine table on both hosts (kept 90 days). A connector may declare a `presign` role; host code asks with `presignSourceItem` and opens a file with `mountSourceItemOpen`. The platform redeems the proof with the app's deployment, checks the minter's key again, judges the item inside the bound folder and the link itself, and chooses the response headers from the file name. `fileSourceChange.content` gains `'at-source'`. `PERMISSIONS.md` shows an app's source reads.
- ca17eeb: The header check for read links to a file kept at the customer's storage (#4315), behind the switch that is off. A connector's `presign` definition gains a required `sample` hook (the new `presign-sample` role) naming one file under the bound folder. The platform signs that file with test header values, reads one byte from the customer's server under the typed-host rule of D-98 with no redirect followed, and records on the connection whether the server honours the headers. It runs when a folder is bound, when the connection is tested (shown as "Files open in a browser"), and from a read whose pass is missing, older than 7 days or for an earlier address. A browser link is issued only after a pass.

  The check is recorded per host a link names, so in virtual-hosted style each bucket's server is checked apart, and the check's values are made of its nonce.

- ed557c0: Reading a file kept at the customer's storage on the app's server (#4315), behind the switch that is off. A connector may declare `process: { tasks, run }`: the app mints a proof with `audience: 'process'` and calls `processSourceItem`, and the platform runs the task as the connection and lands what it answers through the binding, once the item is judged inside the folder. Read links and `process` calls are capped per person (120 and 60 a minute, 600 and 300 an hour) and per install (6 000 and 3 000 an hour), answering `rate_limited`. A mint for a call another app or an agent makes for the person is refused, an MCP tool answer that carries a read proof is withheld from the agent, and a connector declaring `presign` without a secret to sign with, or `process` without a binding, is refused. The presign route refuses a proof minted for `process`.
- 246ded4: Staff can backfill the builder-studio projects removed before a removal marked them for deletion (`POST /builder-studio/removed-projects/backfill`): a dry run by default, a project marked only when no studio workspace of its team still lists it, its 30 days counted from the run, and each page written to the admin log (`backfillStudioRemovedProjects`). Staff drop a mark made by mistake with `POST /builder-studio/removed-projects/:projectId/keep` (`keepStudioRemovedProject` on the admin log), and the daily purge asks the team's agent and every admitted scope's again before it deletes. `HostAdmin.studioAdmittedScopes` lists a tenant's scopes with a studio admission on record, and `ControlPlaneClient.studioAdmittedScopes` reads them.
- 1aea606: Staff can erase one person's words from the builder studio: their messages in the studio's record, and their entries and automatic chat titles in the team agents' chat histories. A dry run first counts them per project, then the erasure runs a bounded share at a time and is repeatable (`POST /builder-erasures`). Every run writes an `eraseBuilderSender` admin-log row with counts only (`HostAdmin.recordBuilderSenderErasure`, contracts' `builderSenderErasureAudit`). engine-assistant gains the in-scope `senderMessages`, `unattributedMessages` and `eraseSenderMessages`, and the `assistant.sender-erased` event.

## 0.279.0

### Minor Changes

- a62439e: Ask in the dashboard shows the query it ran: numbered reads with rows and time, to everyone with a seat in the team (#1749).
- 75a34a0: A hosted build's release is measured, and a release past half of what the builder accepts is filed for staff once a day (`builder.release-size`), before it is refused or a memory reset takes the build (#2931).
- defc3e5: An app's declared issuer scopes (`substrat.issuerScopes`) are now part of its permission surface. `substrat push` carries them in the registry the permission digest covers, and the control plane refuses a push whose declaration and registry copy disagree, so a version that adds or drops a scope cannot be promoted without the permission acknowledgement. The promote diff names each scope gained or lost, in `substrat promote`, the dashboard's promote dialog, Permissions tab and release ledger, and the console. A promote or rollback that moves the scopes settles the machine client of every install it moved in the same request, so a narrowing is taken from the client at once; the answer reports it as `machineClients`. An app that declares issuer scopes needs this CLI to push.
- 58ae1d0: Staff can read who holds which role in an app's scope and take back one named seat (#3721): `substrat scope seats <scopeId>` lists each seat with the holder its role records (`unrecorded` for a role stored before holders were recorded), and `substrat scope unseat <scopeId> --principal <id> --role <key>` prints the role's seats and takes back the one named, in the app's own deployment. It never takes the owner of record's seat in the owner's role, nor their last seat; a seat in a role stored `holder: 'system'` is taken only with `--system-held`; each take-back is audited as a member change (`take-back`). New staff-only routes: `GET /tenants/:tenantId/scopes/:scopeId/role-seats` and `POST …/role-seats/take-back`; on the app, `/internal/role-seats` and `/internal/role-seats/take-back` (an app pushed before them answers that it must be pushed again). The refusal of a system-held role whose seat predates recorded holders now names the two commands.
- cf532aa: A scope can list its own live connections, bound or not (#4828): `listOwnConnections({ controlPlaneUrl, tenantId, scopeId })` in `@substrat-run/vertical-host` answers each one's `connectionId`, `provider`, `label`, `createdAt` and whether it is `bound`, so an app can find a credential an earlier disconnect left and revoke it. It is the bindings read asked with `connections: true` (`ownConnectionSummary` in `@substrat-run/contracts`), on the same route and with the same refusals. It never answers the credential, a revoked connection, the tenant's connections or another scope's.

### Patch Changes

- fd57ead: Two apps of one repository keep their own preview comment on a PR, the setup card asks which app it is about when the repository has several, and two setups of one team started together no longer pick the same workflow file (#2949).

## 0.278.0

### Minor Changes

- b12ef4f: An app that declares `substrat.issuerScopes` gets its machine client at its own team auth-server, registered the way its sign-in client is: at install, on an Identity change and from the Apps list for installs that came before. The control plane reads the scopes from the version the app runs and the issuer from the app's recorded sign-in (an auth-server of the app's own team only), and delivers the client id and secret to the app alone, as `substrat:machine`. No answer carries the secret. A repeat keeps the same client and secret, a declaration that is dropped removes the client, and deleting the app or moving its Identity removes it at the issuer it leaves. New tenant routes: `POST` and `DELETE /tenants/:tenantId/scopes/:scopeId/machine-client`.
- 1e4ce35: D-90 (§5): the hosted transport for a queued peer call the broker delivers itself. The platform broker's peer receiver asks the control plane to deliver one call (`peerIntent` on the drain door, `brokerPeerAsk` / `brokerPeerAnswer` in contracts), which runs the drain's own step for it, behind the control plane's `DELIVERY_BROKER_PEER`, off by default. A call the broker delivered records `deliveryPath: 'broker'` on its receipt, and the readiness read counts it.
- 544ca3a: connector-scripts.md §5.1: a `reconcile` placed on a connector's script lands through a door the router signs (K-58) for the call's script, tenant, scope, connection and record, kept in the connection's own state and closed when the call answers. Each landing carries its own nonce and lands once (`connectorLandingDoorClient`, `landThroughDoor`). As for a probe or a send (D-81), a reconcile reaches a script only where the script declares it enforces a binding carried in the call, which the reconcile carries. Off everywhere: no registration declares the placement and the door's bindings are set in no environment.
- e033bb3: connector-scripts.md §5.2: a `send` placed on a connector's script carries a nonce the platform claims in the connection's own state, bound to the digest of the call's canonical body (`connectorScriptCallBody`), and the script's door consumes it once before it sends (`ConnectorSendNonceGate`, through the egress worker's `connector.substrat.internal` line). A replay, an expired nonce, another body, another connection and a consume after the call answered are refused. The router admits a send to a script only with a nonce and frames its attachments. As for a probe (D-81), a send reaches a script only where the script declares it enforces a binding carried in the call, which the send carries (`credentialBinding`). Off everywhere: no send is placed on a script until a registration declares one and `REMOTE_CONNECTORS` names it, and the egress worker's door is bound in no environment.
- accc763: `defineAuthRoutes` declares routes an app serves that are not operations (a sign-up, the owner claim), and `substrat.client.authRoutes` gives the generated client a typed method for each.
- 26fb7ea: D-83: a named environment's scope is seated as an environment's when its name is defined, on every serve and by `substrat scope provision` (no longer refused 409 for having no owner of record), so a clean-room environment's declared peers hold grants and a call from the same-named environment of a peer app is answered. Its peers are seated no further than the app's install holds them: `peerSeats` takes a cap (`peerSeatCapOf`), a peer status row carries the keys it holds (`held`), and the seat is a route of its own, `/internal/environment-seat`, which a host answers only when it can apply the cap (`appliesPeerCap`), so a deployment whose packages predate it is refused with nothing seated. The cap is stored in the scope and bounds what its peers hold, so the next seat takes back a key the install lost and gives back one it regained (`capPeerDeclarations`). A move into a facet and back carries the source's cap with the scope.
- d8a2234: D-91: the platform's exits name the scope that calls (`x-substrat-egress-caller`, replacing whatever the app wrote), the uploader marks the egress gate binding `isolated` only for a release whose main module is a trusted platform host build, and the fence re-reads that build's state and asks the directory (`gatedCaller`) for the caller's app and kind before it passes a call or injects a credential: a revoked build is refused, an unknown one is inert. All behind `PLATFORM_HOST` and `GATED_FENCE`, off by default.
- a352869: D-90: the pure host's local broker (`createLocalVerticalBroker`) can hold a synchronous call one app makes to another as itself to the target's declared queries, as the router's `PEER_CALLS_QUERY_ONLY` and `substrat serve --peer-query-only` do. It is off by default (`holdToQueries`); a call made for a person is never held, and neither is a queued call, which only the platform places (`broker.placeQueued`): an app's own client has no way to say a call is queued, and a `queued` it passes is dropped. Whatever the switch says, `onAppCall` is told of each call made as the app and whether the target declares it a query, so a harness sees which calls the hold would refuse before turning it on. `SqliteScopeHost.servesQuery` says which operations are queries, and every transport refuses with one text, `peerCommandRefusedMessage` (contracts).
- fbe3bb9: Mail-in works with a Gmail automatic forward (#3563): Gmail's forwarding confirmation, when proven to come from Google, is admitted past an allowlist and held on the address (`MailInAddress.forwardingConfirmation`: the code and the asking address, never the link) instead of landing in the app, and the dashboard's Inbound email card shows the code. An allowlist entry for a whole address now also admits its `+` subaddresses on the SPF-proven envelope sender, which is how Gmail sends a forward.
- e2a4ca1: MCP: a POST operation that only reads declares `mcp: { readOnly: true }` and is hinted read-only (#4710); `mcpClientOf(c)` gives `resolveStub` the client's name, version and protocol revision and a session id, which `initialize` now hands out as `Mcp-Session-Id` (#4736).
- f52b6a2: D-89, Q5: a push that still writes `substrat.calls`, `substrat.people` or an import naming its sender is warned with the exact `dependencies` that replaces it, on both push routes. `refuseOldSpellings` refuses such a push instead; it is off by default, and no stored version stops. `GET /old-spellings` (staff, bounded) lists which running versions still write one, reading calls, people, imports by sender and delegations by app, and saying what it cannot read. `oldSpellingsOf` and `replacementDependenciesOf` in contracts are the one reading.
- 6376985: The platform host is published prebuilt (`dist/platform-host.js`), and contracts lists the builds the platform trusts by digest (`PLATFORM_HOST_BUILDS`, `platformHostBuildState`), each trusted or revoked.
- 1890afb: `substrat.entry.platformHost`: `substrat push` ships the platform's own host the app pins as its main module, with the app's declarations as data and no script of its own, to a plane that lists `platform-host`; the uploader takes it behind its own switch, off by default (RFC §6.4).
- 70a4df5: R2 joins the platform's Cloudflare costs (#3316): each bucket's peak stored bytes and its class A and B operations per day, a tenant's own file bucket charged to that tenant and every other bucket to the platform, at list price before the free tier, with R2 Standard storage at $0.015 a GB-month until 2027-03-14 and $0.0185 from 2027-03-15. Measured only: no tenant's price, allowance or gate counts it. A day whose R2 read failed, or was read before R2 was, shows R2 as not read, never as $0, and the daily pass reads its R2 again while Cloudflare still answers for it (31 days). The console shows it in the cost chart by dimension and beside the script fee.
- 1c28bc4: A scope can end its own connection (#4828): `requestConnectionRevoke(ctx, { connectionId })` in `@substrat-run/kernel` asks for it after the operation's own check. The drain takes the binding's landing key back, drops the binding, takes back every other key the connection holds on the scope, and revokes it, which deletes the sealed credential and the connector's state; the row and its audit entry stay without the credential. The revoke's audit row names the person who asked (`revokedBy`, a new optional argument of `HostAdmin.revokeConnection`) beside the relay actor. A binder that cannot unbind does not hold the revoke back: its key is taken back and the binding left is recorded as a failed binding change. Only a connection the scope owns is reached: the tenant's, another scope's and an unknown one are refused alike. A repeat answers revoked again. The app hears `connection.revoked` only once the directory reads the connection revoked, and `connection.revoke-refused` otherwise. Both adapters now refuse a connector-state write for a revoked connection, so a sweep still running when it was revoked leaves no state behind.
- 692ecdb: Staff can mark a team not billable (D-88, amended 2026-12-24). The platform-granted `not-billable` entitlement carries no plan and an optional end; the reason is kept only on the admin-log row, through the new audit-only `note` on `grantEntitlement`, which no grant stores and `GET /admin-log` shows only to staff. Ending a mark is a row of its own, so who ended it is recorded beside who set it. The staff routes `/tenants/:tenantId/billing/not-billable` set and end it, and so does `substrat billing not-billable`. Every place that judges a payer asks `readPayerStanding`; a mark is not a card for the second-team limit. The console shows the mark on the tenant page, the tenant list and Meters, and the dashboard's Billing tab says the team is not billed. The mark counts in no licensing meter (`foldMeterReading`). A card granted or a mark set releases the hold and pause of every tenant the payer pays for, even when the payer's own row already reads clear.
- 8b85ddc: `<sub-auth-gate>` in elements: shows the app to someone signed in, sends anyone else straight to sign in, and draws a screen only where a redirect cannot work (just signed out, signed in without a seat, a failed sign-in, the loop guard). `SessionState` gains a `no-access` phase, and `signInHref`/`switchUserHref` take a `prompt`. A failed sign-in now returns to the page it started on with `auth_error=<code>` (`LoginError` in oidc-rp). `workerDoor` takes `unbound: true`, which a door declaration may carry.
- d99e9f2: `syncConnections` (and `/internal/connections/sync`) takes an optional `connectionId`: only that binding is polled, and only its own last minute refuses the call, so a scope can sync one of two bindings of one provider. A connection that is not of the provider and bound to the scope answers 404 in the same words whatever it is.

### Patch Changes

- 42c252d: D-81: a platform connector's credential binding is enforced for every provider with no exception. `CREDENTIAL_BINDING_OBSERVE` is removed (a value still configured is ignored), so Bolagsverket's client secret is refused before it is sent anywhere but its token host, in process and in its script, which now holds a call that carries no binding to its own declaration. The hop comparison (`PROBE_CONNECTOR_HOP`) is removed with it, its timing read in TEST on 2026-12-23.
- b629a68: The Auth Server's platform sign-in self-heal says it is made on the proven caller alone (`SOCIAL_RELAY_SELF_PROVEN_HEADER`). The control plane refuses such a call it cannot prove, and an upload no longer counts a bundle carrying the mark as making the `social-relay-self` up-call on the shared credential (K-58 step 7).
- a7ba5b2: The owner seat the platform relays keeps `addressReserved`, and the dashboard's Visit opens an app whose seat is unclaimed, unreserved and past its first-sign-in window through a freshly minted claim link, so an owner or admin opening an older app is seated instead of meeting a 401.

## 0.277.0

### Minor Changes

- 52b7dda: A release whose scopes run as facets is uploaded with the platform's own exit to the egress gate (`SubstratFacetEgress`, named by contracts' `PLATFORM_FACET_EGRESS_ENTRYPOINT`), exported by the platform entry over any export of that name in the app's entry. Nothing reaches it until a deployment switches its facets onto the gate (`SUBSTRAT_FACET_EGRESS=gate`), which no upload does.
- b177de0: The control plane can point a named app's scope facets at the egress gate (`FACET_EGRESS_APPS`, set in no environment): the uploader writes `SUBSTRAT_FACET_EGRESS=gate` on such an app's release that carries a scope facet, and refuses the upload when no gate is bound with the version's declared hosts or the release carries no facet exit.
- f51e41b: `substrat preview create --keep-world` keeps a seeded preview's world as it stands when its build never recorded its end, and builds nothing. keepWorld keeps only what a build left: with no build left open the push is refused and nothing is seated, built or changed (a preview never seeded is not seeded by it), a fresh preview is built as any is, and a build left open with nobody seated is built under a key of its own. A deployment from before keepWorld, read only by its unknown-field refusal, is answered with the vertical-host release that takes it.
- e5d8d49: `platformHostData` (contracts) and `platformHostDataOf` (model-emit): a fully declared entry as the data the platform's own host reads.
- 91c16d6: A promote onto a release that takes its people from another app settles each install it moved as the install step would (the tenant's one live install of the master, or a held binding recorded as the master's). It writes only where `PEOPLE_BINDING_BACKFILL=on`; elsewhere it writes nothing and answers what it would bind (`peopleBindings.dryRun`, `wouldBind`). Either way the answer, printed by `substrat promote`, lists the installs whose tenant must still choose. The owner seat says when an install owes that choice (`peopleChoice`), and the dashboard's app page shows it.
- 7f75584: K-58 step 7: the router's `WIRE_LEGACY_WITHHOLD` (`off`, `canary:<app>` or `fleet`; off by default) sends an app it names every route and call on the envelope alone, with neither shared legacy value, and refuses one it cannot sign. Contracts exports the rollout setting's one reading (`wireRolloutOf`, `wireLegacyWithheldFor`), which control-plane-api's `wireKeysRolloutOf` now is.
- 33f1325: Staff can take back one per-entity grant from the control plane (#4586): `HostAdmin.revokeEntityGrant` on both hosts, `DELETE /tenants/:tenantId/scopes/:scopeId/entity-grants` (staff and the platform service only), and the staff client's `revokeEntityGrant`. On the shared control plane the revoke is made in the app's own deployment over `/internal/entity-grants/revoke`; an app built before it is refused `unavailable` until it is pushed again. A K-21 tombstone, idempotent, and audited as `revokeEntityGrant`, which the console's review queue and the dashboard's activity now show.
- 860a552: With the control plane's `STORE_LOADED_ISOLATES` on, a store driver's release is also canaried under the supervised store entry, in `scopeStoreLoadedCanaryScriptName(driver)` beside today's canary, before any app's script moves; the fleet rebuild and a guarded revoke keep it too (D-70, part 3). Off, nothing reads or writes that script.
- 56792c3: A store driver can run in a loaded isolate of its own, with no network and an empty env, as a facet of its store object (D-70, part 1): `withSupervisedStoreEntry` and the supervised store entry, behind the control plane's `STORE_LOADED_ISOLATES`, off by default and reaching only a store script's first upload. Today's entry refuses an object the supervisor served. `storeDriverReleaseDigest` is also exported from `@substrat-run/contracts/store-release-digest`.
- 9605f74: A seeded preview's scope keeps the world build it began until it completes (`world_build` in `_substrat_meta`), so a seating whose answer was lost, or a push racing another's build, is refused (`WORLD_BUILD_RUNNING`, `WORLD_BUILD_FAILED`) rather than read as built. A completed build's close is tried again by the same instant, a named environment is never discarded for an open build, and a push with `keepWorld` closes one without building, keeping every record.
- 4115155: A seeded preview whose sample world's build does not finish is discarded rather than left reading as built: the door answers `WORLD_BUILD_FAILED`, also for a build asked over people already seated, and the control plane suspends the preview so the next push starts from an empty one.

### Patch Changes

- db39f7e: D-81: a serve always refuses a version whose connector binds a secret to no host; the `unboundCredentialServe` option is removed. The control plane enforces every platform connector's credential binding unless `CREDENTIAL_BINDING_OBSERVE` names the provider, which replaces `CREDENTIAL_BINDING_ENFORCE`; leaving the setting out enforces every provider.

## 0.276.0

### Minor Changes

- a67af49: A plugin built in the studio for one place is published only if the app still lets its builder build there: the app is asked again just before the publish. If it says no, or does not answer in five tries, nothing is published.
- 27e0ee9: `platformHostnameDomain` requires `PLATFORM_HOSTNAME_DOMAIN` and throws instead of using the first base domain; a retried install names the app under it too.

## 0.275.0

### Minor Changes

- 3e1fdd1: A connector sweep or a schedule with no success for 24 hours while it was attempted now shows in the console and, for a connection, on the integration in the dashboard (`GET /failing-syncs`).
- f20b754: An app whose sign-in is not configured no longer tells a visitor which setting is missing or which issuer was refused (#3462): it answers one neutral sentence (`SIGN_IN_UNAVAILABLE_DETAIL`, new in contracts) and logs the reason. `substrat serve` recognises the new answer.
- bc1c317: Speech-to-text usage sums to the list price of all the audio sent (#4724). Each line now carries the rate it was priced at (`listUsdPer1TUnits`), and the usage summary prices the summed quantity once instead of adding rounded lines, so many short clips are no longer $0. Lines recorded before this keep their recorded price. An app picks it up when it upgrades `@substrat-run/vertical-host` and is pushed again.

### Patch Changes

- 6d3c8bb: The control plane's worker deploys minified, so an idle isolate holds about 15 MB less of its 128 MB.
- c8375c3: A preview acts as the app's service accounts: each push gives it the ones production recorded, and one the pushed version adds is made for the preview. Before, every route that acts as a service account answered 503 on a preview. The app's production version must run this release first.

## 0.274.2

### Patch Changes

- b7d662f: The data-loss check before a push no longer stops at the first migration it cannot run on made-up rows. A JSON list column moved into rows with `json_each` is now checked; any other such migration is skipped and named, the ones after it are still checked, and the result stays INCOMPLETE.

## 0.274.1

### Patch Changes

- 2a1959f: The staff cost view prices the Workers for Platforms script fee on the count Cloudflare reports, less the plan's 1,000, not on the platform's catalog, which still counts scripts deleted straight at Cloudflare. Stored days follow at once, since they are priced when read; a day without Cloudflare's count shows no fee. The console's cost chart gains "Not billed", per tenant and beside Cost and Billed. No price changes.

## 0.274.0

### Minor Changes

- 9c5d997: A promote review asks for exactly what the promote refuses, and names each Durable Object class added or removed.

## 0.273.1

### Patch Changes

- 026fd42: The backups of a deleted app are deleted 30 days after the delete, and the delete dialog says so. `ScopeBackupStore` gains `endAll`, which a custom store must implement.
- ce328f6: A view of a platform request shows only the fields its kind lists, so a mail's text is never shown to a reader.

## 0.273.0

### Minor Changes

- c6125f0: The platform can deliver an issuer's back-channel logout to an app of the same tenant (`deliver-logout`). No issuer asks for it yet.

## 0.272.1

### Patch Changes

- 36d51d9: A copy of a scope that keeps taking writes completes, also when a table has a unique index on an expression or when rows are rewritten faster than the copy catches up. The scope's own code reads the copy, so rebuild an app to get this. A copy that is still refused says why and what to do.

## 0.272.0

### Minor Changes

- c580b71: Staff can stop the directory's dual-write, its backfill and its comparison at once, without waiting for the directory object to be rebuilt.

## 0.271.0

### Minor Changes

- ca03b79: The Workers for Platforms script fee is counted from the platform's own catalog, not from Cloudflare's list: each day's live archive, serving, environment and unfinished-copy scripts are attributed per tenant and app (`wfp_catalog_script_days`, `CloudflareUsageDay.catalogScripts`, `readCatalogScripts`), the staff platform-costs reading gains `scripts` (catalog and Cloudflare counts per day, the fee beyond the plan's 1,000), and the cost rollup runs without a Cloudflare token. Once a day the namespace's list (`listDispatchScripts`) is compared with the catalog, and a difference over 50 scripts or 5 % is filed as a `cost.script-drift` row the staff failure digest mails. Cloudflare's own list (`wfp_script_days`) is kept as the reconciliation and no longer priced.

  **Changes a billed allocation:** an environment's serving script (`<stem>_e<ulid>`) and a major's (`<stem>_m<N>`) that is not the app's current serving script are now attributed to the stem's app. Their Worker CPU and Durable Object requests move from `unknown` (no tenant, billed to nobody) to the app's owner. It applies to days the rollup reads once this is deployed; days already read are not recomputed.

## 0.270.0

### Minor Changes

- 63567b2: The console's Meters page draws cost and billing per day above its tables: stacked bars by tenant, Cloudflare cost class or app, or cost against billed, over 7, 30 or 90 days. `GET /meters/platform-costs` carries the per-day cuts by class and app (`series`), optional on a plane from before it.
- 1c1f8b2: The install catalog marks a plugin (D-84): a push whose model declares `plugin: true` records `plugin` on the app's registry row, and the tenant plane's `listCatalog` carries it. Behind `PLUGIN_CATALOG_HOST_FILTER=on` on the dashboard, off by default, a team's New-app catalog lists a plugin only where an active install offers every contract it uses, as the install preflight plans it.

## 0.269.0

### Minor Changes

- 4e16fa6: A retention for version archive scripts, switched off: with `ARCHIVE_SCRIPT_RETENTION=delete` the control plane's scheduled pass deletes a bounded number of archive scripts per pass that nothing runs or names (`archiveScriptDeleteRefusal`): never one production, an earlier major, a live scope, an environment or an unfinished copy uses, none younger than 14 days, and none of the last five versions a channel was promoted to. `report` logs what it would delete. The version is kept and marked `bundlePrunedAt` (`HostAdmin.markVersionBundlePruned`, a directory column on both hosts, audited as `pruneVersionBundle`; the directory refuses a bind onto a marked version, and `HostAdmin.clearVersionBundlePruned` takes a mark back when a hold read after it still needs the script, audited as `unpruneVersionBundle`), and a promote, backout, serve, bind or preview of it is refused with a 409 that asks for a push. A push whose registration fails now deletes the script it uploaded unless a version records it.
- 98bd6ec: The fleet's connection list can read a stream from the tenant objects to the lake, dated, behind `DIRECTORY_CONNECTIONS_LAKE=on` (the send) and `DIRECTORY_FLEET_LISTS=registry` (the read) (K-68 3f, B3).
- 3000ec6: The fleet's scope list can be read from the apps' install indexes, dated, behind `DIRECTORY_FLEET_LISTS=registry` (K-68 3f, B3).

## 0.268.0

### Minor Changes

- 489f482: With bundle admission enforced, a published version's admission rests on how it was made (owner decision 2026-12-21): a release the platform built from a source revision is admitted, listed app or not, and may serve a listed app's prod; any other release waits for staff to approve its exact bytes, whoever owns the app, and a version with no digest of its bytes is admitted by nobody. `publishedAdmission`, `versionAdmissionBasis` and `PLATFORM_BUILD_ADMISSION_NOTE` are new in contracts. With the switch off nothing changes.
- e9c85d9: D-88's hard cap at the free allowance, switched off: with `BILLING_ALLOWANCE_PAUSE=on` (`billingAllowancePause`), a team with no card on file whose month reaches its allowance has its background work paused until a card is added, staff clear it or the month turns. `HostAdmin.setBackgroundPause` writes `tenants.background_paused_until` onto every tenant the payer pays for (a directory column on both hosts), and a tenant provisioned under a paused team is paused too. The control plane's connector sweeps, its scheduled runs and inbound mail delivery skip a paused tenant and leave the work due (`backgroundPauseReader`); mail is still accepted and kept. The owners are mailed once (`pause`), and the allowance read carries `backgroundPause`. Apps keep serving and nothing is deleted.
- a663d11: D-88's hard cap reaches a hosted app's own scopes: the tenant's background pause rides the lifecycle delivered to each scope (`ScopeLifecycle.pausedUntil`, a change of the pause moving the tenant's revision so the heal sweep delivers it). While it lasts, a CP-less scope runs no background work (its retries, jobs and container passes, its schedules, its freshness checks and its sweeper's pass are held as a suspended scope's are, and left due) and refuses a caller's writes (`ctx.sql` writes and the effecting verbs, `forbidden` with reason `payment_required`) while answering its reads. The lapse is judged by the scope's own clock. Nothing is deleted, and a deployment from before the field runs as it did.
- 49fc167: A push to a connected GitHub repository starts its build with a credential for that one commit (D-66). The control plane mints it at `POST /build-tokens` for the platform's own services only; it names the team, the app, the commit, the version and the build's id, lasts ten minutes, and reaches nothing but `POST /verticals/:slug/builds`. Used again it answers with the same build, and so does a redelivery after a lost answer: the caller names the build, and the builder accepts an id once. Building on push stays switched off.
- df42c04: A platform build has a page in the dashboard, and its check runs on GitHub link to it (#2957). It shows the steps, how long each took and how the build ended, and follows a build that is still running. What the build printed is shown to people who can manage the team's apps. The control plane answers it at `GET /tenants/:tenantId/builds/:buildId`.
- 3035ad1: A dispatch to a first-party connector script can carry its attachments' bytes: `connectorCallFrame` writes the call and the bytes into one body and `readConnectorCallFrame` reads them back, refusing a document cut short. Nothing sends one yet.
- 0f2e02b: `GET /meters/cost-anomalies` (staff, `readCostAnomalies`): a Durable Object class's rows read and written per closed UTC day, and what each class, script and the whole day cost at list price, each against the day before and against a ceiling (`COST_ANOMALY_THRESHOLDS`: 3x the day before from a floor, or over a ceiling in rows or USD). The rollup gains a `dispatch_scripts` cost dimension, one platform row a day holding the dispatch namespace's script count (`CloudflareUsageDay.dispatchScripts`, read when the reader names `dispatchNamespace`), and the reading shows each day's share of Workers for Platforms' script fee beyond the 1 000 included scripts (`wfpScriptFeeOf`).

  The control plane's scheduled pass judges each newly read closed day (`cost.jump`): a class, script or the whole day at 3x the day before or over its USD ceiling is filed once as an ops-failure row, which the staff failure digest mails to `STAFF_ALERT_EMAIL`. The console's Meters page shows the jumps and the dispatch namespace's scripts and script fee per day.

- ebce816: The Cloudflare cost rollup attributes a tenant's own platform object (its directory, named `tenant:<id>`) to that tenant (`object`), and the objects that hold no scope in a script only one tenant's scopes run in (sweeper, delivery broker, config, identity) to that installation (`installation`), stored history included. Both show per tenant in the console's platform cost, split by how each cost was attributed, and neither is in any tenant's price, allowance or charge.
- def1831: The staff cost-rollup read pages instead of clipping: `GET /meters/cloudflare-costs` answers a `nextCursor` when the window holds more rows than one page, and takes it back as `cursor`, so a window is read whole even when a single day exceeds a page. `readAllCloudflareCosts` on the staff client walks the pages. `CostDayFilter.after`, `costDayKeyOf` and `costDayKeyAfter` are new in the kernel.
- 1967b93: An entry in `substrat.dependencies` may name the contracts the app uses with that app, for example `{ "app": "todo", "uses": ["@todo/lists@1"] }`. A push is refused when the app's model does not use a contract it names. Naming one gives no access.
- 09d4bd8: A contract use that a `substrat.dependencies` entry names binds only to an install of that app, and a push that names a bound use under another app is refused. `appContractsOfManifestJson` returns the app each named use goes with, as `usedWith`.
- 3919acb: K-70: the admin log is pruned only row by row, each row's sealed archive read back from the lake, opened and matched against the directory's own row first; the census proves the admin log the same way.
- 10a7313: An install whose use of a contract acts as the person holds the offer's keys only for a person, never as itself (D-89 part C). Its contract binding names the contracts its running version uses so (`person`). The offering install marks each one beside its bound marker (`bound-person:`) and seats none of their keys for the app. Neither scope host's door admits the app to those operations on its own call or a delivery, and the checker and the peer status read do not count the keys as the app's. A person's call through the install still reaches them. An app that takes its people from another app may now offer contracts too: its door takes its master's call through an offer, with the keys passed on as `bound`, and `devPeople` does the same locally.
- 14fcab4: An install whose use of a contract acts as the person may read for that person with the keys the contract's offer opens. `offerDelegations` and `personUsesOf` derive both halves, the generated entry hands the door every module's `offers`, and the version flow serves them to the dashboard, which grants the team auth-server's exchange only to such a bound install (D-89). Such a call writes only when one owner holds both apps (D-96). A push is refused when the offers naming one contract open more keys together than a delegation can carry.
- 55f7ff5: Platform costs split the dispatch namespace's scripts per app and tenant: `wfp_script_days` is a new cost dimension (measured and attributed, never billed), and the staff reading carries an `unbilled` block with each tenant's scripts at list price. The namespace's script list is now read by cursor, which also corrects `dispatchScripts` (the page-number list it was counted from answered the same first page again, so the count stopped at 100).
- 3a5d040: The team owner can move an app that Substrat builds from a hosted repository to its connected GitHub repository (#2953, D-66), from the card the repository is set up with. Code that is only in the hosted repository is not copied, studio chats keep their conversations, and a chat with unmerged work stops the move until it is merged or removed. `PUT /tenants/:tenantId/verticals/:slug/repository` takes `replaces`, the id of the hosted project to move, and answers `repointed`.
- 62b9d50: `substrat serve` binds a use a dependency entry names to that app alone, as a hosted install does, and says so when that app is not served; contracts exports `usedWithOf`.
- 8cac15a: The wire envelope has one version, `substrat-wire/2` (K-66, W9). The router and the control plane sign it whenever they sign, and the platform entry refuses a version 1 envelope as `malformed`. `WIRE_SIGN_VERSION` (both signers), `MCP_LINE_CALLER` (the router) and `WIRE_ENVELOPE_MIN` (the control plane) are no longer read; the MCP line's delivery always names its caller. An app whose entry predates version 2 is held at `dual` until it is pushed again. Removed from contracts' `wire-signing`: `WIRE_ENVELOPE_VERSIONS`, `WireEnvelopeVersion`, `WIRE_SIGNED_VERSION_DEFAULT`, `wireEnvelopeTag`, `wireEnvelopeMinOf`, `WIRE_ENVELOPE_MIN_VAR`, `v` on the claims and the signer's input, an expectation's `minVersion` and the refusal reason `version`; from control-plane-api: `platformWireVersionOf` and the signer's `version` setting. `version2-preflight` also holds on any envelope refused in the cutover window outside client noise, and on counts it cannot judge (absent, unread, sampled or cut short).

### Patch Changes

- bb4d9bb: A vertical's worker starts with less on the heap (Cloudflare refuses a Worker whose startup costs too much, validation 10021). The host's API reference no longer ships its 4.75 MB renderer as source text in every worker: it is packed (gzip, base64) in a module loaded on the first request for the page, and the page serves the same script. Contracts declares `sideEffects: false` and marks its top-level schema initializers `/* @__PURE__ */` after `tsc`, so a bundler drops the schemas and modules a worker reads nothing of.
- 36b724a: A tenant's meter can be read on its due-work object's first alarm of a UTC day (K-69), beside the pass's daily snapshot, and `GET /meters/days/compare` sums the two per day. Behind `METER_ON_WAKE`, on in TEST only.

## 0.267.0

### Minor Changes

- fd2bd5f: An app's worker can read an address a person supplies with `publicReadLine`: https on every redirect, without credentials, capped and budgeted, with its `Content-Length` kept. The platform can enable public reads for named apps. A read that fails or is abandoned gives its budget back, and no error repeats the address.
- 35ec5b7: A new experimental subpath, `@substrat-run/contracts/assistant-turn`: what a host that answers a question by reading its own API shares with another. It redacts and bounds what a tool hands a model, builds one answered turn's events on the assistant's stream protocol, and says a read in a person's words.
- 0f90784: The control plane can answer a question from staff about the fleet (`POST /assistant/ask`, `GET /assistant/status`): a model the host injects reads a closed list of reads, field by field, as the person asking. Off unless the host offers one. Each question leaves an `assistantAsk` access-log row, without its words, before the model is asked. In `assistant-turn`, a refused or failed read no longer counts as a source. The label of a read shows `20+` for a page that more may follow.
- 2b77211: A connector field may declare `reaches`: the address of the customer's own server. A push checks it and a promote asks about it; no call reaches the address yet.
- d00921f: The target of a connector call may name the host its customer typed in, with the rule that judges such a host. Nothing sends one yet.
- 543d2f2: The address of a customer's own server is checked, counted and logged when a person saves it, and refused from the app's own server. A connector call carries it only where `CONNECTION_TYPED_HOSTS` is on.

### Patch Changes

- 51beb9f: A connector call that fails because the platform refused its request says so, instead of reporting the provider's 403, and a failed check of a typed credential no longer blames the provider.
- d2f45f6: Migration state that nothing records is no longer reported as success. `GET /fleet/migrations` answers `501` on a control plane that runs no app modules, so `StaffClient.migrationProgress()` now throws a `501` against the hosted control plane. `substrat scope status` says a hosted app's schema is unknown, and the console drops its Migrations tab and the `Schema 0` row.
- 5234ee7: The control plane computes a version's permission digest from the registry it carries, and stores that one.
- 1cd2aa7: A push warns when the app's code holds more than 60 MB of JavaScript heap once it is loaded, since Cloudflare may then refuse it for taking too long to start (error 10021). The platform measures it during the build, after garbage collection, so memory let go of while loading and `ArrayBuffer` bytes are not counted. The version is published all the same.

## 0.266.0

### Minor Changes

- 30a9eb0: An app that keeps no nonces, such as an auth server, is no longer read as keeping them and stays in dual. The up-call path table moves to `@substrat-run/contracts/wire-up-calls`, so a bundle built on this release reads as making only the up-calls it can make, not every one.

### Patch Changes

- 9d2744b: A call to a version uploaded seconds ago is asked again until its scope object can be reached, so creating a preview straight after an upload no longer fails with `this request could not be verified`. The wait ends a minute after the version was made, and the writing operation still runs once. The entry's `wire` line names what its nonce store threw (`cause`, with Cloudflare's `remote`, `retryable` and `overloaded` flags), never its message.

## 0.265.0

### Minor Changes

- ab1d8f4: K-70: the directory records where the admin log's whole archive began, its own backfill walks the admin rows before that sealed per owner (`backfill` with `archive: true`, the `backfillAdminArchive` admin action), and the admin log's prune is refused (`not-archived`) until that walk has ended.
- 8ff7946: The directory lake can carry the admin log's whole archive (K-70). With the archive switched on, each admin row ships beside its projection with the whole row sealed under its owner's archive key. `shredAdminArchive` destroys one owner's key for good.
- 8a22d8a: A contract binding names the contracts its caller's running version uses with personal data, and the offering install marks each one beside its bound marker (D-89, row 14 step 3-3).
- 2d1e228: A module as data, for a host that registers it without its code (Track B, scope-facets.md §9): kernel's `moduleDeclarationOf` turns a registration into one JSON value, `moduleDeclaration` parses it back, and `declaredModuleRegistration` makes the registration a host takes from it, in which every piece of code refuses, naming the facet; `boundOperationFactsOf` and `declaredOperations` are its operations half. Contracts' `declaredOperationInputs` builds the inputs map such a registration carries. Nothing reads a declaration yet.
- 3792ee8: A delegation may name a contract the app offers instead of an app (`{ contract, permissions, channels: ['peer'] }`, D-89): whichever install a tenant binds to the app for that contract may act for a person there with those keys, and no other. The door hands the keys on as `bound`, and both scope hosts count them only once they find the calling install bound for the contract (`delegationThroughBindings`); the dashboard delivers the grant to each bound install (`GET /tenants/:t/scopes/:s/contract-bindings-to`), and `PERMISSIONS.md` names the row by its contract.
- d26478d: contracts: `membershipCopyInput` and the `copyScopeMembership` admin action (K-82).
  kernel: `HostAdmin.copyScopeMembership`, K-82's rollback copy: a person's tenant-node roles set to what a scope whose roles are its own decided, applied only at a later position, with no bound and no fence. The `_substrat_membership_copies` table and its statements.
  adapter-sqlite: the directory builds `_substrat_membership_copies` and takes the copy in one transaction.
  adapter-cloudflare: the directory builds `_substrat_membership_copies` and takes the copy in one unit; a tenant cut over to its own object (K-68 step 3e) refuses it.
  contract-tests: `scopeMembershipContractSuite` holds the copy: a stale or repeated copy changes nothing, a refusal records no position, and the copy raises no fence.
- f57eef5: A module's `peers` may name an app by name only: no operation and no key (`{ operations: [], permissions: [] }`), which grants nothing and keeps a caller pushed pinned to its tenant read under the declared name, so its contract bindings and an operator's switch-off still apply. `PERMISSIONS.md` shows such a row as "none (name only)", holding nothing.
- 40b9512: An offered operation names the output fields that are a person's data (D-89): those the entity it is about declares `erasable` or `outsideText` are found, and the offer's `personal` names the rest. They travel in `model.json`, the module manifest's offer and the permission registry, `PERMISSIONS.md` shows them in a Withheld column, and the promote diff and the bump classifier read a field no longer withheld as a widening. The platform's people contract withholds nothing. An output field is found under either spelling of the entity's column (`displayName` for `display_name`). The push boundary holds a registry offer row's `personal` to what the modules declare, as it holds the row's operations and keys.

  Upgrading `@substrat-run/contracts` adds `personal` to an existing offer whose operation's entity declares such a field and whose output carries it: regenerating `model.json` after the upgrade then shows the field withheld, and the bump classifier ranks that change major.

- 56ed8fe: A contract use may be declared `optional` (D-89): the app runs without an install offering it, so an install is never refused for one. It binds where one is chosen, or where exactly one live install fits and binding it contradicts neither the install another use binds to of the same app, nor a row the app already holds, nor the install its people come from; otherwise it is left unbound. A plugin's use is never optional. The bump classifier ranks an added optional use, or a use made optional, as minor, and a use made required as major. The install preflight marks an optional use in the choices it answers, so an install form owes no choice for one.
- 98c6d9f: An outside connector release declares the options a binding of it takes, in its manifest (`bindingOptions`: flat string, integer, number or boolean fields, #2614). The control plane checks a binding's options against that declaration before the release is called, and refuses (422) an option it does not declare or one outside its declaration; the release's own `bind` is still asked as a second check. The provider's catalog entry carries the declaration, so a connect or bind form can be drawn from it, and a move to a release that drops, changes or newly requires an option is refused. A release that declares no binding options takes none.
- 9dd7fe1: K-70: an outside connector release keeps its own record (`outside_connector_releases`): its newest upload and its newest approval or revoke, caught up from each admin row in the unit that writes it, on every start and after a restore. A live approval, a provider's current release, the catalog's providers and a repeat upload are read from it (`HostAdmin.outsideConnectorReleases`), so none lapses with the admin log's window.
- 1c80600: K-70: the reconcile parity reading judges each pass receipt's kind from the row before it kept in a record of its own (`pass_receipt_priors`, `HostAdmin.passReceiptPrior`), taken when the receipt is written from each scope's newest receipt or kill-switch row (`scope_reconcile_marks`), caught up in the unit that writes each row, on every start and after a restore, and kept as long as the admin log keeps the receipt. A receipt whose previous row the admin log's window has pruned is judged as before, not read as the install's first.
- edca19a: Push sends each module's offers, and both control-plane push routes refuse a registry whose offers differ from what the modules declare.
- 02a5771: A queued call's mark rides the target the platform's call envelope signs, so a signed-only entry hands it on as proven and a mark sent as a header alone grants nothing (#4732).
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

### Patch Changes

- d5b3442: Authorize direct peer writes for a person under D-96 using the plugin's people binding in the K-72 read model. Person calls read only KV and a separate 10-second isolate cache. A rebind takes effect after KV propagation and at most another 10 seconds of isolate caching. The publisher seeds routes for peer delegations and marked people bindings. A missing KV route answers unavailable for 10 seconds per isolate and peer key, with one background publication request per window. The router carries the write facts in the signed peer invocation body, including in signed-only mode. The local serve broker marks calls from the served people master.

  Deploy the publisher and complete the K-63 people-binding backfill before deploying the router's KV-only person path. Verify that the routes and write facts are published before rebuilding a dependent that relies on them. Run `POST /people-bindings/backfill` as a dry run first, then apply it with `dryRun: false` while `PEOPLE_BINDING_BACKFILL=on`. Follow `nextCursor` for each pass and have tenants choose a master for any undecided installs that need direct writes.

- d5d73ac: An entitlement grant or revoke now reaches a tenant's existing installs: a revoked key was honoured until something else reconciled them (#4795).

  `provisionReconcileTarget` and `reconcileProgressOf` take the tenant's list, and `HostAdmin` gains `fleetEntitlements`.

- fc97662: Bind first-administrator setup to the installing account and validate initial credentials at delivery.

## 0.264.0

### Minor Changes

- fd59c8d: An upload carries a supervised delivery broker's facet, behind the switch that ships a scope's facet: `substrat push` packages it once the control plane lists `broker-facet`, the push route binds it beside a supervised scope's facet, the platform's broker forwards to the supervisor the generated entry registers, and the broker's relay goes through its supervisor's handle, pinned to its tenant.
- c29549e: The delivery broker's shadow recorder is deleted, with its comparison: `ShadowRecorder`, `compareDeliveries`, `witnessQueries`, `comparisonSince`, the `shadow` delivery mode, `/internal/delivery-comparison` (`DELIVERY_COMPARISON_PATH`) and the control plane's `/delivery-broker/comparison` are gone. A scope hands an event to its broker only where its mode owes it the lake or the relay, so a live scope owing neither hands off its intents alone. A control plane from before that still says shadow is read as off. The recorder's tables stay, unread, and their rows are pruned.
- 7250c66: A connection keeps the outside connector release it runs, by digest (`Connection.releaseDigest`), and staff move it between approved releases. A normal revoke is refused while a connection holds the release (#2614).
- c0e7cef: An export read can name a wanted type as a member of a contract (`ExportReadInput.offered`, D-89). The producer then releases it to an app bound to the scope for that contract, without the export's `readPermission`, and stamps each event with `offered`. A switched-off or unbound app gets what it always got. Nothing asks for it yet. `PERMISSIONS.md` lists the event members each offer releases, with the read key each skips, and refuses an offered event the module does not export. The release classifier reports events received through an offer separately from the permission keys a bound install holds.
- 5603d00: An app bound to another for a contract is told that app's events of a member it uses: the directory lists it as a subscriber with the member beside the list, and the relay hands that to the producer's export read (D-89).
- fc055b6: An outside connector release is held around every call: a start lease written before the approval is read, a revoke that waits for earlier starts, a script entry that refuses a lapsed lease, and a delivery that keeps the release its first attempt ran until it settles.
- ae542e2: An approved outside connector release can run as a script of its own per digest, behind a relay that admits only its declared hosts and injects its credential (#2614). Off unless the control plane names a namespace for them.
- 72945ae: D-90: a synchronous call one app makes into another as itself is written with the calling app (`peerCaller`) and whether the target declares the operation a query (`peerQuery`), and a staff read, `GET /observability/peer-calls`, names the deployed apps whose calls the query-only switch would refuse. A call placed from a queue, by the control plane or by the router for a named environment, is marked for the target's line (`PEER_CALL_PLACED_HEADER`, handed on beside a signed call's envelope) and counted apart.
- c72ebd3: An app's routes facet reaches the network only through the platform's egress gate, behind the scope facet's switch (off everywhere), through an exit (`SubstratRoutesEgress`) that writes the asserted tenant as the claim over whatever the routes wrote.
- d561e17: A release whose scopes are supervised may carry its routes as a routes facet: behind the control plane's own `routesFacets` switch, off by default, the uploader puts the platform's routes module in front of the app's entry, which hands each routed request to the routes facet with the tenant pinned before any of the app's code runs (`platformRoutesFacetDecision`, `registerRoutesDoor`, `routesFacetHooksFrom`, contracts' `./routes-dispatch`). The door's own paths (`ROUTES_DOOR_PATHS`) never reach the routes, and a request handed on keeps the platform's records of it.
- 5b6b6a7: Track B: the platform can register, read, withdraw and roll back a move of one existing scope into a facet on a deployed app, behind `SCOPE_FACET_MOVE_APPS` (unset everywhere); each staff move is written to the admin log.
- 15c8e10: Staff move scopes into a facet in waves (`POST /facet-moves`: register, withdraw or roll back one app's primary scopes in the tenants named, each audited) and read the progress a page at a time (`GET /facet-moves/progress`).
- 186bf65: A supervised scope can hold the control plane's export, restore, rewind, redaction and delete to its own check of the control plane's version 2 signature, arguments included, behind `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM`, off by default (#3466). The platform entry now hands the control plane's verified call envelope and signature on to the app's door. A held restore's dump travels once, in the signed body.

## 0.263.0

### Minor Changes

- 39fbd5d: `substrat install <slug>` installs an app the workspace owns at its prod version, and `substrat update <slug|scopeId>` moves an install to the current prod version, with no visit to the dashboard. Both require the signed-in person to have permission to manage apps in the selected workspace. A resumed binding reports an unknown owner-seat reservation. An install that needs a choice the workspace leaves open is refused, naming the flag that makes it; an update that would break another install's imports is refused with the listing, unless `--ack-export-break`. Running `substrat install` again finishes an install an earlier attempt left part way. Installs made this way appear in the dashboard's Apps list once they finish. The kernel exports the home-scope rule over scope rows already read (`homeScopeAmong`, `isHomeScopeCandidate`).
- 06c68d8: A module can take an event through a use (D-89): `events.uses: [{ use: '@acme/items@1', event: 'item-added' }]`, with its handler at `imports['@acme/items@1']['item-added']`. An event its producer stamps as that member (`offered`) runs the handler as this app, from whichever install the tenant bound, with no `peers` entry; the kill switch still holds. `PERMISSIONS.md` lists each such event. Nothing stamps an event yet.
- 175d316: An app offers or uses the platform's issuer contract, `@substrat/oidc-issuer@1`, in package.json as `substrat.offers` / `substrat.uses` (D-89). `substrat push` folds it into `provides` / `requires: ["oidc-issuer"]`, so nothing the platform runs changes, and warns when `oidc-issuer` is still written in `provides` or `requires`. A connector in `requires` stays there.
- 9cff2d3: A dependent's binding to its people master records that it is the master's (`peer_bindings.people`, K-63): the install's people step and a person's pick of the master on the peers panel write it, a moved binding keeps it, and `PeerBinding.people` reads it. A control plane switched to `PEOPLE_MASTER_BINDING=enforce` refuses an install's peer call to its people master without such a binding, in the directory and in the routing read model alike; off by default. Staff can record the bindings made before with `POST /people-bindings/backfill`, a dry run unless `PEOPLE_BINDING_BACKFILL=on` lets it write.
- e36b63b: A queued call from another app may start a process in its target (K-81, proposed, amending K-77; D-90 step 3). The process runs each step as the calling app, with its start key checked again before every step, so a revoked grant stops it at the next one. A synchronous call, or a call asking who a person is, is refused. The door answers the run beside the result, and `POST /internal/vertical-run-status` reads it for that app alone. The control plane's drain keeps a call that started a process pending, follows the run each pass and settles the intent when the run ends.
- 477bc89: A use of a contract says whom it acts as and whether a person's data reaches the app (`as: 'person'`, `personalData: true`), and PERMISSIONS.md shows every use that way (D-89).

## 0.262.0

### Minor Changes

- 982b7b0: Add `substrat clone` for hosted app source. People who can manage apps can clone the project branch, and the workspace audit records each issued read.
- 59d7da9: Report each deployment's hosted, connected or missing project repository with a single metadata read per workspace page.
- e093f4c: Show staff the stored fleet prefix and signing public key before placing an installation.

## 0.261.0

### Minor Changes

- fca8335: Allow staff to register regional credentials once in the console and store them encrypted in the control plane.

## 0.260.0

### Minor Changes

- edaa457: Define the regional directory snapshot and its per-region publication key. Add a directory lookup that reads regional route policy and release together and excludes residency-pinned routes.
- 864118e: Add fleet region registration and app placement contracts and staff client methods.
- 8597299: Add authenticated region health probes and a staff client method for checking regional router and directory readiness.
- ba7cf2d: Support authenticated region-local delivery of instance configuration through the existing configure route.

## 0.259.0

### Minor Changes

- a60d8bf: A copy of another app's entity hears of every loss (K-75, #4511): a module's `withheld` handler is told of each withheld event of a type it imports, and every page of a list that declares `position: true` carries each row's newest number (`rowSequences`, `rowSequencesOf`).
- e43f657: A call made for a person between two apps one owner holds may write in the app that owns its people (D-96): the directory reads both apps' owners from the registry, the peer read model carries the answer, the router marks such a call (`PEER_CALL_OWNER_HEADER`), and `workerDoor({ delegations })` holds the call to reads only without that mark.

### Patch Changes

- 6ef7c6c: The field-bag concurrency rule no longer refuses a create: a `derive: 'create'`, or any operation whose input names no existing row by its id or natural key, loads without `concurrency`.
- 2969d4f: The events lake always carries each event's trace id, and a trace read always looks for a trace's events there: the setting that turned it on while the lake's stream was recreated is gone.

## 0.258.0

### Minor Changes

- 1d8617a: `substrat serve` fulfils `provision-child`: the child scope is provisioned under the dev node, kept across restarts and drained; the rules it shares with the control plane's drain move to `@substrat-run/contracts`.

  A child's id is reserved for its parent and slug before the entry is asked, the child types the home type declares are judged before anything is written (`childTypeRefusal`, shared with the kernel), and a child is recorded before its request settles `done`.

## 0.257.0

### Minor Changes

- 6589d68: An operation can declare `waits: { job }` (D-90): its route waits for the process it starts and answers 200 with its result and the run's final status, or 202 with the run's status address `GET /api/runs/{runId}`, which the person who started it, or one holding the job's start key on the entity it holds, reads.
- 29a41f3: An operation declared to wait is documented with both its answers, the 200 beside the run and the 202 with where to follow it, and its generated client method follows a 202 to the run's end (D-90).
- 60d1432: An upload can bind the platform's egress gate, with the app, the version and that version's declared outbound hosts as the binding's props.
- 68e95a6: The permission registry carries the contracts an app offers, so an offer gaining an operation or a key moves the permission digest and a promote asks before an app bound for the contract may do more. The promote diff, in the dashboard, the console and `substrat promote`, names each change.
- 31df219: `appDependenciesOf` is the one reader of what an app depends on (D-89): the apps it calls, where it takes its people from, the events it consumes, who may act for a person in it and the capabilities it needs, read the same whether the app wrote `dependencies` or the declarations it replaces. `callsOfManifestJson` and `peopleOfManifestJson` read through it.
- 49ab03a: D-94: archiving a plugin built for a scope turns its sign-in client off at the tenant's auth-servers, and restoring it turns it on again. `PATCH /internal/managed-client` pauses and resumes a client the platform registered: paused, it signs nobody in, its tokens are gone and no account page lists the app. The archive happens first; when an auth-server cannot be told the route answers 502, and the same request repeated finishes it.

## 0.256.0

### Minor Changes

- dc3b321: An app serving a call made for a person may ask the install that made the call who that person is: the call reaches that install's `@substrat/identity.person@1` questions alone, holding that offer's permissions for the one call, with nothing seated (D-96).
- 8be7d9e: `platformHostnameDomain` names the domain a platform hostname is minted under: `PLATFORM_HOSTNAME_DOMAIN` when a deployment sets one, else the first of `PLATFORM_BASE_DOMAINS`.
- 244f40a: D-94: a person an app lets build for a scope confirms the install of a plugin built for it (`studioInstallFor`, `ControlPlaneClient.studioInstall`). The app is asked again on every call. The confirmation names the digests of the version's install review and of the promote review over the version it replaces, and the entitlement keys the plugin needs that the tenant does not hold, and anything else answers the review again. It adds the plugin's own name and none of those: an install that needs one the tenant lacks is refused until the workspace's owner adds it. The own name counts as one of them when an engine, or another app the tenant can install or runs, goes by it (`ownNameEntitlement`). A plugin the tenant suspended or archived is refused until the tenant turns it on or installs it again. Each step is a request to the control plane's own route as the tenant holding the scope, and each install is written to that tenant's admin log first (`confirmStudioInstall`).
- 244f40a: D-94: a plugin a store owner installs from the studio gets a default hostname and a sign-in at the auth-server its store signs in at. `POST /internal/managed-client` takes an optional `place`, which lists the app beside its tenant's other places in the same transaction as its client, and a later delivery of the tenant's set leaves it listed. `studioInstall` answers `hostname` and `signsIn`. The reap of a plugin built for a scope removes its client and place at the tenant's own auth-servers too.

## 0.255.0

### Minor Changes

- 38662bd: A promote that changes the database of a private app copies every install before the new code is served, and is refused with nothing changed when a copy fails. `substrat promote … --without-copy` (`acknowledge.withoutCopy`) releases it without one, and is recorded. The copy is a backup the platform deletes after 30 days; `promoteVersion` takes `judgeOnly` (K-79).
- 22a9c68: A contract may offer an entity other apps keep copies of: the list a copy starts from and the events that carry it on. An install whose use does not say that it handles a merge and an erasure is refused (K-75).
- 7e21262: An event another app receives says where it stands in its entity's own stream: `event.sequence` has its number, and the number of the last event before it that the receiver was due, so a copy of the entity can tell a loss from an event it never subscribed to. An app that offers an entity keys its events on it, so they arrive in order (K-75). `RelayRouter.subscribers` answers each app with the types it imports.
- b2e6275: A named environment holds a scrubbed recording of a connector's calls, one per provider (D-93): `substrat environment connector-recording <name> <provider> <file>`, `HostAdmin.setEnvironmentConnectorRecording`, `PUT`/`DELETE /verticals/:slug/environments/:name/connector-recordings/:provider`. Production holds none. What answers from one is a separate choice.
- b2e6275: A named environment's connector calls can be answered from its recordings instead of the provider (D-93): `substrat environment effects <name> recorded-connections`. Nothing is sent, and a request with no recorded answer is refused. Off until the control plane switches it on.
- 3b74595: A paged list may declare `position: true`: its first page also says where the scope's event stream stood, so another app can start a copy from the list and read the events on from there (K-75).
- 2224604: D-96: a peer call may name the scope it means (`scopeId` on `peerClient(...).invoke` and `door.peerAs`): an install of the target app in the caller's tenant, or a child scope under one. It reaches that scope or is refused with `not_found`, never another one. A caller bound to one install may name that install and the scopes under it.
- 91068a5: A queued call to another app reports back: when it ends, the platform writes `peer-call.done` or `peer-call.refused` into the scope that asked, so a consumer can act on it without polling (D-90).
- b18c31a: An operation that only reads can say `query: true`, as one served by `GET` already does by its method. Behind a router switch that is off by default, another app's synchronous call made as that app may reach only such an operation, and a write in another app is queued (D-90).
- c383787: One tenant's directory object can be restored from its export into a fresh object, under a new epoch. Staff list a tenant's exports and load one through the control plane's directory-split routes. The restore is audited first, as the new `restoreDirectoryObject` admin action, and never brings back the key of an erased person. The backfill fills a restored or rewound tenant again.
- 2eedf53: D-94: reaping a scope deletes the studio workspace kept for the people its app let build there: the source and its repositories, the sandboxes and the chats. It is the last step before the directory ends the scope, after the scope can no longer be restored. While a turn or a build runs in the workspace, or the studio cannot be reached, the reap is refused before it backs up or wipes anything. A scope nobody was ever let in to build for has no workspace, and is reaped without asking the studio. A reap asked again with a backup after an earlier try was cut short still takes no second one, and its refusal now names the backup the earlier try stored. The dashboard's Delete and Retire then finish with that backup instead of failing.

### Patch Changes

- 47e9645: An install that no version ask reaches (no receipt yet, or one that left something open) can be reconciled from its tenant's alarm instead of the scheduled pass. Off by default.

## 0.254.0

### Minor Changes

- cd15762: A push that asks for an accepted build is accepted whatever the size of its source: the control plane streams the snapshot to the builder, which keeps it as it arrives. Before, a source over 8 MiB encoded was built while the push waited. `SourceBuildService` gains the optional `acceptStream`.
- 1240470: An accepted build keeps whose push it is: its release is recorded in the audit log as the pusher's, not the builder's. A push by someone who may build for one scope alone is now accepted too, and judged within that scope's bounds when it is published. Such a build starts within two minutes of the push, as one that is waited for does, or ends asking for a new push. `SourceBuildService.accept` and `acceptStream` take the push (`SourcePush`), and the control plane API takes `serviceActor`.
- a325431: A connector field that declares `injectAs` is never handed to the app's code, in any call, a typed credential's trial included. A field without it still is, and the install review says that the app sees it. `injectsConnectionCalls` is accepted and has no effect. `callConnectionFor` no longer takes the role, and `connectCredentialDrainHandler` takes the host and the actor, so a credential that was stored is never reported to the app as refused.
- 80065ec: A contract binding now admits the install it binds. The directory records the contracts a binding was made for on its peer-binding row (`contracts`, read back by `peerBinding`), and `HostAdmin.contractBindingsTo` reads the live bindings to an install. Every reconcile and provision carries that list, an empty one included, and the install's deployment converges its bound markers on it (`applyContractBindings`): a marker for each listed install, every other tombstoned, each bound contract's offered keys seated for the calling app. `/internal/provision` and `/internal/reconcile` take `contractBindings` and answer what they did. The contract-bindings route writes the contracts onto a row already held to the same install, and it and a move on the peers panel reconcile the installs they touch at once, answering `seated` per binding. An install's receipt keeps the list its reconcile delivered (`Scope.boundShapes.contracts`, compared with the new `HostAdmin.contractBindingTargets`), so the sweep reconciles one whose bindings moved while it could not be told. `setPeerBinding` with an empty `contracts` records none, and picking an install on the peers panel binds the contracts the app uses and that install offers. `peerGrantsStatus` counts a bound contract's keys. The retire guard and the push check read the install a row names and the contracts it carries. A use is bound to one install: picking another app's install on the panel takes the contracts it offers off the row that held them, and `contract-bindings` refuses (`binding_held`) a contract another install already holds. `setPeerBinding` takes `keepHeld`, which refuses (`conflict`) to move a row that names another install, in the write's own transaction; the contract-bindings route passes it, so two binds at once keep the first.
- b5437b5: The cost ledger records both Durable Objects of a scope in an app that runs both scope classes, so a scope served from a facet is billed for all it uses. The app names both at `/internal/scope-object-id`, `VerticalClient.scopeObjectId` is now `scopeObjectIds`, and a scope recorded before its app ran the second class is asked again once the bill shows an object of it that belongs to nobody. Nothing changes for an app with one scope class.
- 8c78b04: - `substrat dev` and `substrat serve` refuse a call to a host `substrat.outbound` does not declare, as the platform does; `--any-outbound` sends it for that run.
  - `contracts` exports `undeclaredOutboundRefusal` and `EGRESS_HEADER`, the refusal a local run answers with.
  - The local connector hold answers with the shared refusal; nothing changes in what it says.
- 99644ce: Every event carries its place in its entity's own stream: `entitySeq`, the count of the entity's events up to and including it, on the envelope and in `readHistory` and `readScopeHistory`. It counts every event about the entity, so a jump means a missing event only to a reader that receives all of them. It is kept through an erasure and a prune. Events written before this release have none.
- 38d1f87: A named environment holds secret settings of its own (D-83, #3530). A setting the version it serves declares secret is given with `substrat environment set <name> <KEY>`, which asks for the value without echo or reads it from stdin, or on the environment's Settings tab. It is sealed before it is stored, listed by name only and never shown again, and delivered to the environment at once and on every serve; production's secrets are never carried. `KEY=value` is refused for a secret key and stores nothing. `HostAdmin.setEnvironmentSecret` and `openEnvironmentSecrets` are new, `setEnvironmentSetting` answers `hadSecret`, and an environment lists `secrets`. One new directory table, `environment_secrets`, empty until a secret is set.
- 7aad3ed: `DELETE /tenants/:t/connections/:id/bindings/:scope` and `substrat connection unbind` take one app off a shared connection, leaving the connection and its other apps.
- 00060eb: D-94: a person an app lets build in a scope pushes with a scope-builder credential (`mintScopeBuilderToken`, `scopeBuilderTokenAuth`), handed to the studio with the app's `allowed` answer. It reaches only the deploy routes, and a push is refused before anything is published unless it is a plugin whose every use the app serving the scope offers, it names no other app (`calls`, `people`) and imports no events by name, and an app already registered was recorded as built for that scope (`scopeBuildRefusal`). The directory records that scope on the app (`builtForScope`). Which app it may push, and that the scope is an active one, is judged before the build starts too (`scopePushTarget`), the directory refuses a registration for one scope on an app not recorded as built for it, and the build's source is kept in the scope's own studio workspace (`BUILT_FOR_SCOPE_HEADER`, the optional `builtForScope` of `SourceBuildService`), so a refused push changes no source of the tenant's.
- dbc41d1: A script's scopes, sweeper and delivery broker ask for a drain over a binding that names the app, where the uploader gives one, instead of with the shared credential (K-58 step 6, #3374). Off until `SCOPE_PROMPTS_SERVICE` is set.
- e793a5b: `substrat serve --peer` binds the apps it serves by contract: an app that uses a contract is admitted by the served app that offers it, as a tenant's install is. `contractUseMisfits` says where an offer does not fit a use. `serve` also runs a served app's declared build in that app's own directory, so a peer with a build starts.
- 54e7cb4: D-88's serving ceiling, off unless `BILLING_SERVING_CEILING=on`: when a team with no card on file writes usage, its month is checked against the ceiling (`BILLING_SERVING_CEILING_USD`, default 50), at most once per 15 minutes. Past 80% a warning notice is recorded once a month, and at the ceiling every tenant its payer pays for is held until the month turns and a stop notice is recorded; each notice goes to the control plane's `servingNotify` option, which the control plane wires to the dashboard's new `BillingNotices` entrypoint (a service binding, `BILLING_NOTICES`). The dashboard mails the team's active owners from its own roster, so no owner address enters the control plane; without the binding a notice is recorded and logged as unsent. A card, a staff clear (`POST /tenants/:tenantId/billing/serving-hold/clear`) or the month's turn ends the hold. Billing shows the ceiling and the hold, and the cost rollup takes an `onRecorded` hook.
- ee65aed: The router always asks the scope a store call names whether the call's proof is live, and always admits an active child of the dispatched scope (K-64, #2996, #2995). Its settings `STORE_PROOF_CONFIRM` and `CHILD_STORE_CALLS` are gone, and with them `STORE_PROOF_CONFIRM_SETTING` and `storeProofConfirmOn` in `@substrat-run/contracts`. An app built on a `@substrat-run/vertical-host` older than 0.251.0 cannot answer the ask, so its store calls are refused until it is pushed again.
- 2d3255b: The store envelope's version 1 is gone (K-67): a store call always names its actor. Contracts signs, parses and verifies version 2 alone (`SCOPE_STORE_ENVELOPE_VERSION` is `2`, and `issueScopeStoreEnvelope` requires `actor`), and both store entries refuse a version 1 call as malformed. `STORE_CALLER_ENVELOPE_V2_SCRIPT` (router), `STORE_PLATFORM_ENVELOPE_V2_SCRIPT` and `STORE_ENVELOPE_MIN_SCRIPT` (control plane) are no longer read. Removed from contracts: `SCOPE_STORE_ENVELOPE_VERSIONS`, `ScopeStoreEnvelopeVersion`, `STORE_SETTING_ALL`, `storeSettingSelects` and the `v` option. Removed from control-plane-api: `envelopeMin`, `envelopeV2Script` and `envelopeMinScript`.
- a0a232a: D-94: each studio admission is written to the admin log of the tenant holding the scope (`admitStudioBuilder`, admin action `admitStudioBuilder`), naming the scope, the app, the version that answered and the login's issuer and subject; the directory lake keeps only the app and the version. An app's `allowed` answer is returned only once its row is written.

### Patch Changes

- 79ac887: An event edge always runs between the two apps' home scopes (K-64, #3625). Where a tenant has several live installs of an app, the earliest one sends and receives its events, as it already answers a peer call. Before, such an edge was refused as ambiguous and delivered nothing. An edge still waits while the home scope is suspended and several other installs are active. The options `homeScopeEnds` and `eventEdgeHomeScope` and the control plane's `EVENT_EDGE_HOME_SCOPE` are gone.
- ce2b854: `instant` takes a time written to the minute (`2026-12-11T09:00Z`) whatever zod your lockfile resolves, and gives it back with its seconds. From zod 4.5 it was refused.
- c334e0d: `model.json`, `openapi.json` and `asyncapi.json` write a nullable field one way whatever zod your lockfile resolves, and a release whose files carry the other spelling is no longer refused or counted as a breaking change. The first push of a new `npm create substrat` project works again.

## 0.253.0

### Minor Changes

- be34991: A connector that declares `injectsConnectionCalls` holds no credential in its probe or its whole-connection sweep either: the platform injects it for the one connection the call is made for.
- 16bd071: D-88's serving hold: `HostAdmin.setServingHold` holds every tenant a team's payer pays for until a given instant, and a tenant provisioned under a held team is held too. A held tenant's routes answer 503 with `Retry-After` at the hold's end, and its peer calls are refused. Nothing sets a hold yet.
- e326f84: `@substrat/studio.builder@1` (D-94): an app says whether a person signed in at its issuer may build in the studio for a scope. An app offers the contract in its model; the offer's keys are seated for the offering module's system principal, and only for a contract the platform calls (`PLATFORM_CALLED_CONTRACTS`). The deployment answers the platform at `/internal/platform-contract` (`answerPlatformContractLocal` on both hosts); the control plane asks at `/internal/builder/studio-builder` (`ControlPlaneClient.studioBuilder`), and the studio keeps an answer at most 300 seconds. All behind `STUDIO_TENANT_SIGN_IN`, set in no environment.

### Patch Changes

- 6ce4608: An outside connector release whose live approval records an isolation condition unmet is refused on every use (#2614).

## 0.252.0

### Minor Changes

- 586b68e: The install preflight reports, for an app that uses contracts, which live install of the tenant each use would bind to and what an install would be refused for (`contracts`), read from the offers the tenant's installs run. It refuses nothing yet. `appContractsOfManifestJson` reads a stored manifest's contracts.
- 9b4fb38: An app can declare the contracts it defines, offers and uses, and that it is a plugin, in its model: `appContractsOf` renders them for `emitModel`, and `emittedModel` refuses a malformed contract name, a schema outside the comparable subset, and a plugin that uses no contract. Nothing binds an install on them yet.
- 95ead02: A module manifest can declare the contracts it `offers`, each with the operations serving it and the keys they check (`offersDeclaredBy` reads them off the model). `PERMISSIONS.md` renders them in an "Offered to bound installs" section. Both scope hosts' peer doors admit an install a tenant bound for an offered contract (a `bound:<contract>` marker naming that install, `boundMarker`) to that contract's operations alone, and the checker lets it hold only the keys of the contracts a live marker binds it for on that scope (`boundOfferedKeys`). Nothing seats a marker yet. The bump classifier reads that section, so a changed offer is a flagged minor rather than an unread section judged major.
- 5b27b96: Add the studio client protocol (`STUDIO_CLIENT_PATH`, `studioClientEnsure`, `studioClientRemove`): the platform registers the studio's sign-in client at a tenant's issuer, one per tenant (D-94).

## 0.251.0

### Minor Changes

- f44afc9: A child scope type may declare `accepts: ['app']`, and then host code of its parent calls it as the app itself (`getChildScope` with `actor: { kind: 'app', moduleId }`), through that module's system door in the child (K-64, #2995). Off unless declared; the child's store door still takes a person only. The public `getSystemScope` and `getSystemAttachments` refuse a child its type keeps behind the parent, as `getScope` does, so the system door is no way round the declaration; schedules, job passes and relayed calls still run in every child.
- 89b0727: Add the contract comparison (app-contracts §4): `contractOperationFits`, `contractEventFits` and `contractSchemaFits` say whether an offered contract's schema fits a use, and `contractSchemaOutsideSubset` names the keyword where a schema leaves the comparable subset. Nothing refuses on it yet.
- 22ca6c0: K-68: the staff team list and a hostname's claim are read from the directory registry — a summary row per tenant that the tenant objects will project into it (nothing projects yet, so the list stays empty and `GET /tenants` stays the staff list), and `GET /directory-registry/tenants` and `GET /directory-registry/hostnames/:hostname`, staff only and each on the access log (`listRegistryTenants`, `readHostnameClaim`).
- 00afcf5: K-69: a team's platform usage breaks each app's fixed-cadence rows out of its rows written and read as a "scheduled wakes" line (`scheduledWakes`, `scheduledWakesCounted`), priced as the rows it came from, so the total is the same; the dashboard's usage view shows it.
- cb9640e: A call from another app reaches the app's home scope when the tenant runs several installs of it, where it was refused as ambiguous (K-64, #3625); a child scope is never the instance a call or a binding reaches. A resolution that chose the home scope says how many installs it chose among (`among`). The people binding, event edges and their replay lever keep needing exactly one install.

## 0.250.0

### Minor Changes

- a0dce40: A failed connector call may say how long the refuser asked to be left alone (`retryAfterSeconds`, at most a day), and `connectorCallFailureOf` reads it off a throw's `retryAfter`. `ConnectorCallFailed` holds it as `retryAfter`, where the email relay reads a sender's, so a send that answered its throttle is retried no sooner than one that threw it.
- 7a8debb: contracts: `DEPLOY_CLIENT_HEADER`, `deployClientHeader` and `deployClientOf`, the label a deploy client names itself with (D-66).
  cli: `substrat push` names itself and its version on the deploy request.
  control-plane-api: the deploy route writes one `deploy-build` line per build, accepted or waited for, with the client that asked.
- b1e5c87: The drain is retired (`DELIVERY_DRAIN_RETIRED`) only for a scope whose running version was recorded at push as handing a sweeper's report to the delivery broker: `platformBrokerSweepHandOff` on the stored manifest, decided from the bundle by `platformBrokerSweepHandOffDecision` (it carries `PLATFORM_BROKER_SWEEP_HANDOFF_MARK`, adapter-cloudflare 0.255.0 and later), and read by the host's new `scopeLeavesDrain`. A version pushed before the record, or built on an older adapter, keeps the drain.
- 08d3799: K-70: a read-only census of the directory lake. `HostAdmin.directoryLakeCensus` reads the keys of the rows a prune of a data set to its window would delete, with the prune's verdict, and `GET /directory-lake/census` names each one the lake does not hold.
- 91b625f: A staff admission of a version may carry the digest of the install review it was made on (`POST /verticals/:slug/versions/:id/admit` with `{ review: { digest } }`). The admission's admin-log row records it, and the control plane refuses one whose digest the version's stored rows no longer give (`install_review_stale`). An admission without one is judged as before.
- 60e2c97: A team's month against its free allowance counts the tenants it provisioned, itemised in `managed`; a managed tenant's own read names the team it is billed through (`billedThrough`), and its changes are judged by that team's card and month (D-80).

### Patch Changes

- 2896605: A broker-live scope whose intent caps are lifted (B18, K-74) refuses at nothing: the 256-row and 4 MiB ceiling, and the reserve a routed connector delivery left for the module's own intents, are removed now that the drain reads pending intents in pages (#4183). Removed from the kernel: `MAX_PENDING_BROKER_LIVE_REQUESTS`, `MAX_PENDING_BROKER_LIVE_BYTES`, `BROKER_LIVE_MODULE_RESERVE_ROWS`, `BROKER_LIVE_MODULE_RESERVE_BYTES`, `PENDING_INTENT_LOAD_SQL`, `pendingIntentLoadOf`, `PendingIntentLoad`, `brokerLiveRoomRefusal`, `brokerLiveRoutedRoomRefusal` and `assertBrokerLiveRoom`. Every other scope refuses as before.

## 0.249.0

### Minor Changes

- 3d0fd7a: A team's free allowance (D-88): Billing shows this month's usage at the platform's price against 5 USD free, with what is left or over. The control plane answers it at `GET /tenants/:tenantId/billing/allowance`, behind `BILLING_ALLOWANCE=on`. Nothing is charged yet.
- 7849297: Changes past the free allowance (D-88): a team past this month's 5 USD with no card on file is refused pushes, deploys, promotes, previews, environments, new apps and studio changes, with a message telling the owner to add a card in Billing. Running apps keep serving. Behind `BILLING_GATE=on`, off by default.
- 1ac9295: A team's card on file (D-88): the platform's billing app tells the control plane whether a team has a card through a new `set-payment-standing` request, and the control plane grants or revokes the team's `payment-method` entitlement. Only the app named by `BILLING_APP`, in its own tenant, is admitted; unset, the request is not handled.
- 677cd85: Issuer mail can be proven on the broker (K-74). An issuer answers `GET /internal/delivery-mode` with the mode it holds, read without telling it anything (`IssuerDeliveryModeState`, `ISSUER_DELIVERY_MODE_PATH`), and `VerticalClient.issuerDeliveryMode` reads it (an issuer from before the read, answering 404 or 501, is unacknowledged). Retirement readiness then answers an issuer's mail `broker` only when the control plane routes it to the broker and the issuer acknowledges the live fence; otherwise `unsupported`, naming which half is missing.
- 129bd24: K-67: a preview's sign-in record follows the version it serves, so an older push's delivery records nothing (#4134), and a subject erasure that names no sign-in finds the person's own: the issuer the directory records and each login the app binds to them (`/internal/people/logins`, `HostAdmin.scopeSignIn`, `personLogins`).
- 67748af: A script-side lake writer can have its batch sealed by the platform (K-74). The control plane's `LakeSealerCalls` entrypoint seals one scope's personal-data payloads with the directory's subject keys, for an app listed in `DELIVERY_BROKER_LAKE_WRITER_APPS` (exact app IDs, off by default). Contracts gain `LakeSealerCallsBinding`, `LakeSealAnswer` and the binding's names.
- 0e7930c: The uploader can give a listed app's script its own lake writer's bindings (K-74): the outbox stream, the control plane's sealer with the app in its props, and the row shape (`lakeWriter` on the uploader; `OUTBOX_LAKE_BINDING`, `OUTBOX_LAKE_TRACE_ID_BINDING`). Off unless `DELIVERY_BROKER_LAKE_WRITER_APPS` names an app.
- e077e27: The broker's lake receiver can ship a scope's events from the app's own script, sealed and stamped through the platform's sealer, where the uploader bound the outbox stream and the sealer (K-74). The Pipelines event sink moves into the kernel; control-plane-api re-exports it.
  The writer splits a batch into seal calls under both of the sealer's bounds, `LAKE_SEALER_MAX_ITEMS` and `LAKE_SEALER_MAX_CHARS` (now in contracts), so a backlog of large payloads is not refused as one call.
- 598be9e: The platform drain reads a scope's pending intents in bounded pages (#4183): `ScopeHost.listPlatformRequestPage`, `readPendingPlatformRequestPage`, a paged answer on the vertical's pending route, and `VerticalClient.listPlatformRequestPage`, which reads an older deployment's whole list as one page.
  A row's stored bytes (`PLATFORM_REQUEST_ROW_BYTES_SQL`, which the page bound and the broker-live budget share) now count every column, its id, status, attempts and instants included, since a restored row carries them as stored.
- 252161a: Saved cards (D-88): `paymentCardChange` is the provider-neutral shape a payment connector lands when a card holder adds, replaces or removes a card: the holder, whether they have a card now, and its brand, last four digits and expiry.

### Patch Changes

- 3a30ce0: `queueView` reads a deployment's queue page, whose `content` and `environment` it decides itself, instead of refusing it as an unrecognized key (#3877).
- 9ec8648: The K-67 store settings (`STORE_CALLER_ENVELOPE_V2_SCRIPT`, `STORE_PLATFORM_ENVELOPE_V2_SCRIPT`, `STORE_ENVELOPE_MIN_SCRIPT`) also take `all`, selecting every store script; one exact script name stays the canary form.
- e6ec6c9: The wire capability record says whether a deployment's entry admits the internal MCP line's caller row, and the readiness report and `wire-keys version2-preflight --mcp-line` list what blocks the router naming it (#4159).

## 0.248.0

### Minor Changes

- 2fd5b6f: A container pass's public reads are counted against the daily budget per (tenant, app) the app's worker reads share (D-86, owner decision 2026-12-09): contracts adds the `PassPublicReads` binding's names and schemas, the egress worker exports the entrypoint, the uploader binds it to a pass-box script with the app in its props where the control plane names the egress worker's service, and the pass box admits and settles each hop through it, refusing a read past the budget with a 429.

## 0.247.0

### Minor Changes

- 2af1c05: Installing an app that takes its people from another app of the team (K-63) binds it to the team's install of that app. The control plane's new `POST /tenants/:t/scopes/:s/people-master` reads the running version's `people` master and, when the team has exactly one live install of it, records it as the app's peer binding for the master, so the person question keeps reaching that install after a second one is added, and refuses rather than moving to another when it goes away. No install, several, or a binding already held writes nothing, and the answer (`peopleMasterBinding` in contracts) says which. The dashboard's install and resume end with a **Bind where its people come from** step that calls it, and an unbound app still installs.
- 2b7a4dc: A named environment has settings of its own (D-83, #3530). A person gives it a value for a setting the version it serves declares, neither a secret nor a model choice, with `substrat environment set <name> KEY=value` (`PUT /verticals/:slug/environments/:name/settings/:key`, `DELETE` or `substrat environment unset` to stop delivering it; `HostAdmin.setEnvironmentSetting`, audited with the key and never the value). It is delivered to the environment's scope at once and again on every serve, after what the app carries from production (`previewCarry`), so its own value wins, and production never sees it. `substrat environment ls` lists the keys. New in contracts: `setEnvironmentSettingBody`, `ENVIRONMENT_SETTINGS_MAX`, `ENVIRONMENT_SETTING_VALUE_MAX` and `settings` on an environment; in the kernel: `setEnvironmentSettingIn` and `APP_ENVIRONMENT_SETTINGS_COLUMNS`.
- 5b670f6: A pushed source snapshot names the files the platform's builder already holds by their SHA-256 instead of carrying them (#4196). The builder's image keeps its own checkout by content and lists it at `GET /source-builds/held-files`, behind the builder's `SOURCE_HELD_FILES` switch, off by default; `substrat push` asks for a snapshot of 2 MiB or more and sends the rest inline, and sends every file inline to a platform that lists none or no longer holds one it named.
- af3f2f3: Production is only ever offered a release. A version with a semver prerelease part (`0.23.1-pr-1048.2` from a PR preview, `-test.<run>` from the test environment) is a preview or test build. The dashboard's "Waiting for production" card, an app's Deployments tab, the console's promote dialog, `substrat status` and `substrat promote --review-only` no longer offer one, or default to one, as the next production version. A promote still warns about a schema change from a prerelease it crosses. New in contracts: `isPrereleaseVersion`.
- c223c24: A public read follows its redirects in the platform, at most five (D-86): contracts adds `PUBLIC_READ_MAX_REDIRECTS` and `publicReadRedirect`, and a container pass's box follows each read's chain itself, judges every next hop by the public-read rule before anything is sent to it, and refuses a sixth redirect, whatever the client asked for. The supplied pass box in the platform entry is re-emitted with it.

## 0.246.0

### Minor Changes

- d504f6a: A push's snapshot no longer passes through the control plane's memory. `substrat push` writes the snapshot as the request's last key and says so (`x-substrat-snapshot: last`). The control plane then reads and judges only the fields before it, and streams the rest on to the builder, refusing the request as it streams if it leaves that shape: a key twice, a key after the snapshot, anything after the closing brace, or more than `SOURCE_REQUEST_BYTES_MAX` bytes. The builder refuses a request whose fields differ from the ones the control plane judged. A push of about 35 MB failed with Cloudflare error 1102 because the control plane held its snapshot as text and parsed at once. A CLI that does not send the header is read whole, as before. `@substrat-run/contracts` adds `sourceBuildScalars`, `sameSourceBuildScalars`, the header constants, `SOURCE_REQUEST_BYTES_MAX` and the optional `SourceBuildService.buildStream`.

## 0.245.0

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

- 5054c19: A push's source goes to the builder as the control plane received it, rather than parsed, serialised again and encoded, so the deploy route holds the snapshot twice at its peak rather than three times. A push of about 34 MB or more went over the control plane's memory limit and failed with Cloudflare error 1102. `SourceBuildService.build` takes the received request as an optional fourth argument.

## 0.244.0

### Minor Changes

- 88eafb3: A pasted connection credential is typed into a form the platform owns, so the app never holds it (#3374 decision (b), the write-only door, #3476). An operation calls `requestConnectCredential(ctx, { provider, fields })` from `@substrat-run/kernel` after its own check, and its worker sends the browser to `connectCredentialUrl` (re-exported from `@substrat-run/vertical-host`). The control plane's form probes and seals what the person types with the upsert relay's own core and answers with `connection.credential-stored` or `connection.credential-refused`. It runs behind a switch that is off by default (`CONNECT_CREDENTIAL_FORM=on`); off, the form stores nothing and each request is refused with its event. `openConnectCredentialForm`, `submitConnectCredentialForm` and `connectCredentialDrainHandler` are the control-plane-api half. vertical-host's `upsertConnection` deprecation note names the replacement.
- 7c6b266: D-81 inside a connector's own script (B16), off by default: a probe to a first-party connector script may carry the connection's credential binding (`credentialBinding`, `connectorScriptCredentialBinding`), which the script enforces. The router's `ConnectorCalls.describeScript` asks a script what its version declares (`CONNECTOR_DESCRIBE_PATH`, `connectorScriptDescription`, `connectorScriptDescribeTarget`) with no credential and no egress host; the control plane sends an enforced provider's probe to its script only when the script declares it, and keeps it in process otherwise.
- 8d25208: D-85: a container pass is priced at Cloudflare's list price for what its instance holds, times the markup in force (100 % by default, 0 % for a preview); `containerPassCostOf` and `containerPassPriceOf` replace the placeholder `CONTAINER_PASS_RATES`. A subject erasure that ends a pass's run now closes and announces its record (`job.pass-ended`, `lost`), and a scope copy closes the records it carried without announcing them. Behind settings that are off, the control plane serves a tenant's priced passes from the lake (`GET /tenants/:tenantId/container-passes`) and a preview create restores a reaped pass-box application (#4107).
- ec0b09a: A manifest's `delegations` may give an acting app the person's own keys, `permissions: 'own'` (#3360), in place of a key list. It names `mcp`. Every module naming one actor declares the same form, and `own` beside a list is refused. The registry carries it to `substrat push`, the push boundary and the dashboard's delivery, which hands it to the team auth-server as the grant form #3360 added. `PERMISSIONS.md` renders it, the promote diff itemises a move onto it as a widening (`ownKeys`, `listed`), and the bump classifier ranks that move minor and flagged, and a move off it major. The peer door (vertical-host's worker door, the dev issuer's people) takes a declaration of either form and caps nothing by `own`, which never reaches it.
- 7740fd7: K-66 amended (#4149): a router route delivered on the internal MCP line to `/api/mcp` may name its caller — the master app, its scope and the person (`person:` and the bearer's digest) — and the platform entry records it for the receiver (`wireVerifiedCallerOf`). Anywhere else a route naming a caller is still refused as `caller`. New in contracts: `wireCallerShapesOf`, the rows the signer and the verifier hold an envelope to. The router signs the row only when `MCP_LINE_CALLER` is `on`, off by default, because an entry built before this refuses it.
- f650b58: Calls as the person between a team's apps, over MCP (#3360, one-model §5.6). A delegation grant may name the person's own keys (`permissions: 'own'`, `OWN_KEYS`) instead of a key list: the call may do whatever the person holds in the host, and a tool with no single leading key stays refused to it on the MCP endpoint, as to every delegation. The form reaches the MCP channel only; a peer call carries a key list. New, behind the issuer's `MCP_PERSON_EXCHANGE` setting (off by default) and the dev issuer's `personExchange` option: an app trades a person's bearer at its own MCP endpoint for a five-minute token to another app's MCP endpoint, where that app delegates to it on both the `mcp` and the `peer` channel. The token carries the MCP client the person was using, so the host holds the call to that client's policy (`AuthSubject.client`) and its history names it (`delegationStamp.client`). Kernel: `ScopeDelegation` gains `ownKeys` and `client`.
- 5b732ab: `substrat.dependencies`: one entry per other app an app depends on (`{ app, people? }`), which push folds into `calls` and `people` and records on the deploy manifest.
- 9ea4990: The router can confirm a store call's proof with the scope it routes to before it signs the call (B5): `confirmStoreProof` in the kernel, `storeProofConfirmLocal` on both scope hosts, `/internal/store-proof-confirm` in vertical-host, the path admitted for the router's signature, and the router's `STORE_PROOF_CONFIRM` setting, off by default. The egress worker passes the dispatch's deployment to the router with each store call.

## 0.243.0

### Minor Changes

- 64e5134: The platform's internal MCP line (#3360): a master app's forwarded MCP call is delivered to another app of its own tenant as an ordinary request to that app's `/api/mcp`, on the router's public path, so the target's request wrapper, bearer verifier and per-tool ceiling all run. The app POSTs to `MCP_LINE_URL` with the person's token and the target's resource in `substrat-mcp-resource`; egress hands it to the router over the existing peer binding with the dispatch's caller, and the router delivers only when the resource's hostname is an app in the caller's tenant and the token names exactly that resource. A delivery goes on the version 2 wire envelope alone, never the shared router credential, and is refused when the router cannot sign it so. Off by default: the router refuses every call on the line unless `MCP_LINE` is `on` and it signs version 2 (`WIRE_SIGN_VERSION=2`). New in contracts: `MCP_LINE_HOST`, `MCP_LINE_URL`, `isMcpLineHost`, `MCP_LINE_RESOURCE_HEADER`, `MCP_LINE_FORWARDED_HEADERS` and `mcpLineCaller`.
- feaa989: The directory records the sign-in each app instance was delivered, and the router verifies a person's token on a store call against it (K-67, #3567). Each delivery of `substrat:auth` (the configure route, a managed tenant's provision, a preview's login) records its issuer and the app's own client, never the secret, on the scope's row (`HostAdmin.recordScopeSignIn`, optional and audited, implemented by the Cloudflare host; a reap clears it). The record rides the resolved route (`RouteTarget.signIn`, and `sign_in` on a KV route entry, present only when one is recorded) to the router, which hands it to egress with the dispatch, and egress passes it back as the store call's caller. It replaces the router's own per-app setting, which is removed. Off by default: the control plane records only with `SCOPE_SIGN_IN_RECORD` set to `on` (off, a delivery of `substrat:auth` clears any record instead), nothing is backfilled, and until an instance's next delivery a store call naming a person is refused, as before. With it on, one delivery at a time holds the scope until its record (`HostAdmin.beginScopeSignIn` and `abandonScopeSignIn`, optional, over a new directory table `scope_sign_in_holds`, at most a minute): another delivery is refused with a 409 problem document meanwhile, a delivery that changes the record clears it as it begins, a held delivery is aborted after 45 s (`configureInstance` takes an optional `deadlineMs`), and for ten minutes after a hold left unreleased every delivery records null, so the directory never records an older sign-in over a newer one. New in contracts: `scopeSignIn` and the `recordScopeSignIn` admin action. The pure SQLite directory carries the two new columns and records nothing.
- 9b11546: K-67, off by default: a generated entry's store call from a route of the app's own can be the signed-in person's without route code asking. `workerDoor` takes `storeCalls(env)`, which decides who a `door.storeCall` naming no `onBehalf` is for (`'person'` obtains the session's token as `onBehalf: 'session'` does, and keeps sessions' refresh tokens), and `onBehalf: 'app'` makes the app's call regardless. `renderEntry` (and `substrat entry`) writes it for an app declaring scope stores and routes, read from `SUBSTRAT_STORE_CALL_PERSON`, which the uploader binds only for the apps the control plane's `VERTICAL_STORE_CALL_PERSON` names (exact app IDs, none by default, never fleet-wide). `oidcRpAuthProvider` takes `keepRefreshTokens: false`: with a refresh store, nothing new is asked for or kept and logout still deletes a kept row; `sessionToken` answers `reauth` for a session that keeps no refresh token before it asks the issuer anything.

## 0.242.0

### Minor Changes

- 3c421d6: A checkout opened inside a vertical's request is a role of the connector call contract (`checkout`, #3377): contracts adds it to the first-party call, `firstPartyCheckout` makes the call over the opened connection with the live ledger and the scope's door beside it, Stripe serves it (`stripeCheckoutCalls`), and the control plane takes that path for a provider in `CONNECTOR_CHECKOUT_CALL`, unset everywhere.
- 49dde95: A first-party dispatch can carry what the platform opened for it, the delivery half of a hop (D-73, #3377). Contracts' `connectorCallOpened` is an optional `opened` on a first-party dispatch: each sealed cell's value beside the cell it came from, and each attachment declared by id, filename, content type and length, its bytes beside the call in the order declared. Scrive serves a dispatch from it when handed no delivery doors, and `scriveDeliveryOpens` names what to open from the event and the ledger, so a redelivery opens nothing. The control plane opens them and carries them behind `CONNECTOR_DELIVERY_IN_CALL=scrive`, which no environment sets. Off, the delivery's doors are handed beside the call, as before.
- 5b35ebd: A connector's `reconcile` may answer what it lands instead of being handed a door into its scope (#3377): contracts adds `land` and `holds` to an ok call answer, `withCarriedState` checks the held rows live, lands each in the call's one scope as the connection, then applies the writes, Stripe's sweep answers that way (`stripeReturnCalls(…, { carried: true, answered: true })`), and the control plane takes that path for a provider in both `CONNECTOR_STATE_IN_CALL` and `CONNECTOR_LANDING_IN_ANSWER`, unset everywhere.
- 6a054a9: A connector call can answer a compare-and-swap write of its connection's state, the third hop role of D-73 (#3377). Contracts' `connectorCallStateSwaps` is an optional `swaps` on an answer: each writes its value only while the row still holds what the call was carried, and one that lost is dropped. `withCarriedState` applies them for a call that holds no lease, over the rows it carried and only those, and refuses a swap under a lease, beside a plain write or on a projected read. Stripe's sweep reconcile serves the rows its call carries (`stripeCallState`: its checkout row and its scope's binding) and answers its write of the row as a swap; a checkout Stripe no longer has is marked missing by the pass. `firstPartyPassReturnDoor` takes a connector's `carriedState`, and the control plane carries Stripe's rows behind `CONNECTOR_STATE_IN_CALL=stripe`, which no environment sets. Off, the ledger is handed live, as before.
- 04a3c2d: D-86: a worker's public reads are counted against a daily budget per (tenant, app), reads and bytes (`PUBLIC_READ_DAILY_REQUESTS_DEFAULT`, `PUBLIC_READ_DAILY_BYTES_DEFAULT`), held by a `PublicReadBudget` Durable Object in the egress worker; past it a public read is refused with a 429 and `retry-after`. Only behind `PUBLIC_READ=on`, off in every environment.
- f676c00: D-86: an app's worker may declare a public read (`substrat.publicRead`: `true` or `{ maxBytes }`). The push carries it on the manifest, the route read lifts it beside the outbound hosts (`RouteTarget.publicRead`), and the router hands it to the egress worker, which admits a `GET` or `HEAD` to an undeclared public host as a public read only behind `PUBLIC_READ=on`, off in every environment.
- 5bb84bc: The egress gate refuses every address literal as a platform rule (`isEgressAddressLiteral` in `judgeEgress`), and `defineEgressGate` given no deny list is fed the platform's from `SUBSTRAT_PLATFORM_DOMAINS`, refusing every call when it names none. The packaged gate is re-emitted. The gate is still bound nowhere.
- 5409069: An approved outside connector release can be called (#2614). Contracts define the connector worker protocol, major 1 (`outsideConnectorCallRequest`, `outsideConnectorCallPath`, `outsideConnectorResultOf`): the D-73 call narrowed to the declared roles, never a credential value, no configuration. `callOutsideConnector` admits the release on every call, refuses an undeclared role, sends through a transport it is handed and refuses an answer outside the protocol. The control plane keeps release bytes behind `OUTSIDE_CONNECTOR_RELEASES=on`, off by default; without it the routes answer 501 as before.
- e14e07d: A container pass's record goes to the lake (D-85, K-70), behind the pass-record switch that is off by default (`SUBSTRAT_PASS_RECORDS=on`, `passRecords` on the pure host). Each close of a pass record is announced in its own transaction by a kernel-authored `job.pass-ended` event (`jobPassEndedPayload`, frozen at schemaVersion 1: the pass, its run, app and version, runtime and instance type, start, end, duration, outcome and egress per host). The claim that takes a vanished pass's run over closes its record as `lost` at its last stamp in its transaction. The platform's pass box counts each request its container sends out on the open record, by host (`_substrat_job_pass_egress`, at most 100 hosts a pass, the rest under `*`), through the scope host's new `recordContainerPassEgress`. The kernel exports `closeJobPass`, `loseVanishedJobPasses` and `recordJobPassEgress`, which both adapters' job stores run.
- 211a6f6: A process run that ends `done` keeps the ledger rows that name a person, and its end writes each step, approval and compensation to the outbox as `job.step-recorded` (who acted, never a step's memo; at most 32 per end, then a count of the rest), classified with the person it names, and under the trace of the call that started the run, which `ctx.jobs.start` now records on it.

### Patch Changes

- 0dbdf1d: The kernel's, the contracts' and both adapters' refusals and errors say app instead of vertical and module where they said engine (D-75). A value stored or matched elsewhere keeps its words: the auto-admission note (`auto-admitted: private vertical`), which the staff gate compares with what a version stored, and a log line an operator searches for.

## 0.241.0

### Minor Changes

- ee5c6c5: A mailed connect link is asked for by writing (K-58 step 6, #3374 decision (b)). An operation calls `requestConnectLink(ctx, { provider, to, subject, message })` from `@substrat-run/kernel` after its own check, and the platform mints the link and mails it through its own sender, so the link's URL never reaches the app; it answers with `connect-link.sent` (the link's id and expiry) or `connect-link.send-refused`. The control plane runs it behind a switch that is off by default (`CONNECT_LINK_SEND=on`); off, each request is refused with its event. `mintConnectLinkUrl` and `connectLinkUrlOf` are the mint core the relay and the new handler (`connectLinkSendHandler`) share. vertical-host's `mintConnectLink` and `listConnectLinks` deprecation notes name the replacement.
- 56ec35d: D-85: a scope can record each container pass (what it ran on, from when to when, how it ended), read back with `jobPasses`, behind a switch that is off by default (`passRecords`, `SUBSTRAT_PASS_RECORDS=on`), and a pass is priced from a dated rate whose figures are a placeholder of 0 (`containerPassPriceOf`).
- 14c8946: A directory object (the registry and each tenant's) can be restored to a point in time (D-78). Staff read an object's bookmarks and rewind it through the control plane's directory-split routes. The rewind is audited first (the new `rewindDirectoryObject` admin action), and without `force` it is held to a bookmark the object recorded within 24 hours and refused for a tenant cut over. Its answer carries the bookmark that undoes it. With the control plane's bookmark switch on, each object records a bookmark before its own schema changes; off by default.
- ae00aed: A relay between two environments' brokers (D-83, #3530; K-74). Behind a router switch that is off by default (`ENVIRONMENT_BROKER_RELAY=on`), a named environment's broker relays to the broker of its pair, the environment the same rule as its peer call resolves, dispatched as no install, and the relay envelope names the pair's environment (`relayEnvelope.target.environment`, new and optional), which vertical-host's relay door hands to that environment's broker (`deliveryBroker(env, tenant, environment)`). Production's relays are unchanged and name no environment. A scope supervisor refuses a relay naming an environment. The router's dispatch decision gains `targetEnvironment`. Off, an environment's relay is refused as before.
- eaebbfa: A named environment can be paired with an environment of another name of a target app (D-83, #3530). A person pairs it per target app with `substrat environment pair <name> <app> <env>` (`PUT /verticals/:slug/environments/:name/peer-pairs/:target`, `DELETE` to pair it by name again; `HostAdmin.setEnvironmentPeerPair`, audited), and every peer resolution then reaches that environment in place of the one of its own name. It is never production at either end and never falls back to the same-named environment. Off by default: a pairing can be made only on a control plane with `ENVIRONMENT_PAIRED_PEER_CALLS` set to `on` (`environmentPeerPairs`), and taking one away is never refused. New in contracts: `setEnvironmentPeerPairBody`, `PEER_PAIRS_PER_ENVIRONMENT_MAX`, and `peerPairs` on an environment; in the kernel: `setEnvironmentPeerPairIn`, `environmentPeerPairIn`, `APP_ENVIRONMENT_PEER_PAIRS_COLUMNS`.
- 647fe27: A named environment whose target app has no environment of its name can be answered from recorded calls (D-83, #3530). A person gives the environment a scrubbed recording of that app's answers with `substrat environment record <name> <app> <file>` (`PUT /verticals/:slug/environments/:name/peer-recordings/:target`, `DELETE` to take it away; `HostAdmin.setEnvironmentPeerRecording`, audited without the recording; the directory scrubs what it is given whatever its `scrubbed` mark says, `scrubbedPeerRecordingOf` in the kernel). The router answers a call whose operation and input match a recorded entry exactly and dispatches nothing (a recorded input keeps each redacted value as a digest of the original, so two inputs that differed never share an answer); a call the recording does not hold, or one made for a person, is refused, and production is never called in its place. Off by default: the router answers from a recording only with `ENVIRONMENT_RECORDED_PEER_CALLS` set to `on`, and until then such a call is refused as before. New in contracts: `peerRecording`, `scrubPeerRecording`, `answerFromPeerRecording` (both now async), `scrubJsonValue`, `digestScrubJsonValue`, and `peerRecordings` on an environment.
- fa4b20b: A scope type may name the role its owner is seated in (`ownerRole` on a scope type declaration, one of the type's own roles). Provisioning and the owner hand-over seat that role on a scope of the type, and `ownerRoleKey` stays the role for a type that names none. The registry carries it only when declared, so no permission digest moves; the permission diff, `PERMISSIONS.md` and the bump classifier show a change to it.
- a960fd0: A subject erasure can name the person's sign-ins (K-67): the control plane computes their store actor under every actor key it holds (`storeActorKeysFrom`, `storePersonActors`) and hands those to each store's `substrat.erase` as `actors`, beside the subject. With no key held, such an erasure is refused before anything is erased.
- 0f46b43: The flip to `signed-only` (K-58, RFC wire-signing follow-on 7), behind the control plane's `WIRE_DOWN_CHANNEL`, off by default: a fleet walk gives `signed-only` only while the cutover counts are clean and the lists hold standby keys, an upload follows the walk, and each script needs a bundle whose scope host keeps nonces (`nonceStore` on the capability record). The readiness report reads the counts, and its `signed-only` gate is no longer advisory.

## 0.240.0

### Minor Changes

- 46f1028: A vertical-defined connector can hold no credential on its scoped calls (Track D): `injectedConnector` in `@substrat-run/vertical-host/connectors` declares `credential: 'injected'`, and `bind`, `sweep` and `dispatch` get a context without `secret`. The declaration refuses one whose secret field lacks `injectAs`, and the platform sends those calls no secret (`callConnectionFor`). The probe and a whole-connection sweep keep the credential, since they serve no scope. Connectors defined as before are unchanged.
- 7ada012: A vertical-defined connector's secret field may declare `injectAs` (a bearer token, or the value alone in one named header): how the platform would inject it into an app's request that names it by reference (Track D). `injectionSchemeOf` reads it; a push refuses `injectAs` on a field that is not secret. The credential resolver now answers the scheme a field declares and refuses a field that declares none.
- 059f0e6: `PLATFORM_EGRESS_DENY` and `platformEgressDeny(platformDomains)`: the platform's egress deny list for the gate (Track D): private-network names, cloud instance metadata services, and the platform's own domains. Also at the import-free `@substrat-run/contracts/egress-deny` subpath. Nothing uses it yet.

### Patch Changes

- a656ccd: `resolveInjectedCredential`: the resolver credential injection in the egress worker asks (Track D). It opens only the caller's own connection of a vertical-defined connector its running version declares, and answers the value with the field's D-81 binding and injection scheme, or a refusal that names no value. Nothing calls it unless the control plane's resolver switch is on. A credential value with a leading or trailing space, which a header would trim, is refused rather than sent changed.

## 0.239.0

### Minor Changes

- 902ac00: An outside connector's release can be uploaded, approved by a person and revoked on its exact bytes (#2614, outside-connectors.md §2). Contracts carry the release manifest and upload shape (`outsideConnectorManifest`, `outsideConnectorReleaseUpload`) and three admin actions; hosts write each step as one admin-log row (`HostAdmin.recordOutsideConnectorRelease`). The control plane names a release by the digest it takes of the bytes it received (`bundleDigestOf`, as a listed version is admitted, #3612), keeps the bytes content-addressed and hashes them again on every read, and reads a release's live approval back from the admin log on every ask, refusing when the log cannot be read. The routes answer 501 unless the control plane is given a store for the bytes (`outsideConnectorReleases`). Nothing runs a release yet.
- 1fd6619: Module code reads the platform's profile copy of a person (K-63) with `ctx.personProfile(principal)`, read-only and scoped to the operation's own scope, through a reader each host is handed (`personProfiles` on `SqliteScopeHost` and `defineScopeDO`); the generated entry wires it to the tenant's identity directory. The profile answer also carries the person's address, kept in the same copy and removed by the same erasure.
- f23ca92: A scope-store call can be made for the signed-in person (K-67). Host code passes the person's access token as `onBehalf` (`getScopeStore`'s options, or `door.storeCall`); the router verifies it against the issuer the platform records for the app, signs a pseudonymous person on the store envelope's version 2 and strips the token, or refuses with `substrat.person_refused`. No issuer is recorded for any app by default, so a call with a token is refused and every other call is made as the app, as before. A host with no router in front of its store refuses a token, and a direct binding hands the driver the actor `app`. `@substrat-run/contracts/store-actor` adds `storePersonActor` and `storeSessionActorVerdict`, the rule a driver ties a session to its actor by.
- 01b36d3: Every event records the W3C trace id of the call that emitted it: a `trace_id` column on the outbox, stamped by both scope hosts from `InvokeOptions.traceId` or the request now running, lifted onto the drained event as `traceId`. The events lake writes it once its stream is recreated with the new schema and the control plane's `LAKE_EVENTS_TRACE_ID` is on (off by default). The control plane names the delivery broker's Analytics Engine dataset in each environment.

## 0.238.0

### Minor Changes

- e3a6b75: A listed app's named environment serves a newer major from a fresh script of its own, as production does: its data moves there once and the script it left keeps a rollback snapshot, and is deleted at a later serve once that snapshot has expired. A private app's environment still serves every version on its one script.
- 3cfd5e1: The receiving app's broker applies the delivery policy each relayed import declares: a relayed event goes into its store under a subscription per import (attempts, backoff, order per key and dead letter), an undeclared one under the platform's policy, and the uploader writes each version's imports as `SUBSTRAT_BROKER_IMPORTS`. A relayed event carries its ordering key.
- f7f9233: A local `substrat serve` with a supervised broker sets its local-serve marker (`LOCAL_SERVE_MARKER_VAR`), and a scope supervisor holding the local platform credential reads it as a standalone script's evidence only with no control plane configured and the dev node pinned (`localServeStandalone`). Serve refuses a project that sets the marker itself.
- 53795e9: A queued peer call (`peer-invoke`) reads as one of three answers, `commandAnswer`, through `peerInvokeAnswerOf`: accepted with its request id while queued, done with the target's result, or refused with a taxonomy code. The drain journals a code for every peer refusal, and a refusal at the target's door settles at once instead of being retried.
- 79bc39d: The person contract gains a profile question (K-63): a dependent's door asks the master what a person it let in is called, keeps the name as the platform's profile copy beside their login rows, and removes it when the master erases the person, counting it on the erasure's receipt (`profiles`). Declared with `substrat.entry.people.profile`.
- b5b3fdf: A version's capability record can hold the SHA-256 digests of per-deployment values for its legacy checks (`perDeployment`, Q10, #3374 decision (c)), minted with `mintDeploymentCredential` and digested with `deploymentCredentialDigest` from `@substrat-run/contracts/wire-auth`. The control plane accepts such a value on its up-call routes only for a scope the holding script serves. The fleet walk carries the digests and refuses to withdraw the lists of a script that holds them, and the readiness report stops naming that script's up-calls. A capability-record read takes `deploymentRef`, and `perDeployment: true` for only the records holding values. A person delivers the values with the staff re-wrap, `POST /verticals/:slug/rewrap`: a dry run by default, and applying it needs `versionRewrap: 'on'`. It serves a never-rebuilt version again in place with values minted for its serving script (`VerticalBundle.ownLegacyValues`, which the WfP uploader puts under its `legacyCredentialNames`). The readiness report's standing per-deployment blocker is gone, since each script is now named by its own up-calls.
- edebe33: A version can carry a retirement date (`VerticalVersion.retiresAt`) for a version that holds back the retirement of the platform's shared credentials (#3374 decision (c), K-58 step 7). Staff set it with `HostAdmin.setVersionRetirement`, or `POST /verticals/:slug/versions/:id/retirement` while the control plane's `versionRetirement` is `on` (off by default). It must be at least 90 days out, it is never moved earlier, and each change is audited. The date is shown on the owner's version list and in the release notice of every install that runs the version (`retirement`). Nothing happens at the date.
- ee54a04: The router's client geo headers (`x-substrat-geo-country`, `-region`, `-continent`) are listed in `WIRE_UNSIGNED_HEADERS` as carrying no authority, so the platform entry hands each one on, in the form the router writes it, when a signed envelope alone admits a route: a vertical keeps its geo in `signed-only`. Contracts gains the `./routed-geo` subpath, which imports nothing, for bundles that must stay small.
- bfd7658: RFC wire-signing Q5: the streamed attachment upload is signed with a stream marker (`substrat-wire-stream/1:<length>:<sha256 of the metadata header>`) that the platform entry verifies without reading the body, and the control plane checks the stored sha256 against the one it hashed while sending, removing a mismatched attachment through the new `POST /internal/connector-attachment-discard` and recording an ops failure. `WIRE_UNSIGNED_ROUTES` is now empty, and the readiness report blocks `signed-only` on every script whose entry cannot verify a marker (`streamMarker` on the capability record).
- 3b08edb: K-66: the control plane signs envelope version 2 (the actor `platform`) behind its own `WIRE_SIGN_VERSION`, refusing a call it cannot sign that way; and a deployment can refuse version 1 (`SUBSTRAT_WIRE_ENVELOPE_MIN`, refused as `version`), given by uploads and the fleet walk only while the control plane's `WIRE_ENVELOPE_MIN` is `2`, and recorded as `envelopeMin` on the capability record so the walk and the readiness report see it change. Both are off by default.

## 0.237.0

### Minor Changes

- df6a191: An app that takes its people from another app of the team (K-63) no longer shows an unclaimed owner seat and a "Get claim link" button that could only be refused. The owner seat the control plane relays carries `peopleFrom`, the app its people come from, read off the running version's `people` declaration, and the dashboard's Owner seat card says so and offers no claim link.
- dbb7b4f: A supervised scope's supervisor can check a peer call's router-signed envelope itself before its facet runs it (`admitSignedPeer`), behind `SUBSTRAT_SUPERVISOR_SIGNED_PEER`, off by default: the peer door hands the envelope on beside the call (`verticalInvokeLocal`'s `signedPeer`), and the facet runs the signed operation and input.

## 0.236.0

### Minor Changes

- e15f2ae: The MCP surface says more about how its tools are used. `mountOperations`' `mcp.instructions` (and `mcp.code.instructions`) answers the handshake with the server's instructions, text or a per-request function, omitted when absent. An operation's `mcp: { destructive, idempotent }` hints what a write does that its method cannot say, so a `POST` that archives is marked destructive and the client decides whether to confirm it; `defineOperations` refuses one on a `GET` and `destructive: false` on a `DELETE`. A derived operation route now reads a field declared as an array from a repeated query parameter, as `mountRoutes` does (`?keys=a&keys=b` is `['a', 'b']`). The dev issuer registers clients dynamically (RFC 7591), serves RFC 8414 metadata and mints an access token for the `resource` a client names (RFC 8707), so an MCP client signs in to a vertical's local `/api/mcp` with the picker.

## 0.235.0

### Minor Changes

- 2f55e01: Share the persisted platform identity-pool key across relying parties and describe the current OIDC configuration in the starter playbook.
- 5928fc6: The egress gate, packaged for no upload yet: contracts gains zero-import `./egress-gate` and `./outbound-match` subpaths (`matchesOutboundHost` moved unchanged into a module that imports nothing, still re-exported where it was), the gate imports through it, and the platform entry emitter builds it into a self-contained module that exports `defineEgressGate` alone.
- 83f01d3: Add `secretBoxCanaryPreflight`: what each SecretBox canary mode would do with a host's key on its directory. It seeds nothing and leaves one access-log receipt of verdicts (`secretBoxCanaryPreflight` joins the access-log methods).
- 009aec8: The served version's declared outbound hosts as a platform binding (`SUBSTRAT_OUTBOUND_HOSTS`), written beside `SUBSTRAT_VERSION_ID` on a push and every in-place serve only when a control plane opts in with `servedOutboundBinding`; contracts gains its writer and reader.

### Patch Changes

- 3015eff: Have generated CI workflows report pending staff admission and skip promotion or test scope binding until the version is admitted.
- 30a6a69: Queue generated preview and cleanup jobs per app and pull request. Skip both jobs on Dependabot pull requests.

## 0.234.0

### Minor Changes

- 0cd0ce5: `checkRunExternalId` and `parseCheckRunExternalId`: a platform check run's `external_id` (`<buildId>:<stage>`), written and read back by one pair.
- dbb0db4: `connectorCallFailureOf` reads a connector's caught error as the drain does (status, who refused, code), and a failed call answer may carry the permission key a platform refusal names, which `ConnectorCallFailed` keeps for the attribution.
- 6330a09: The reconcile parity read splits the batched pass's receipts by why it wrote them (K-69, #3540). Each version row of `GET /verticals/:slug/reconcile-parity` carries `passReceiptKinds`: the installs whose pass receipt was a first receipt, a follow-up, behind on a receipt, or unjudged, each judged from the admin-log row before it on the install, with at most 200 such reads a reading. For the app left to the wake, only `behind` is work the wake owns. The kernel exports `SWITCH_ACTIONS`.
- fe47c84: A trace can carry the broker's delivery events from the lake as an optional source (`sources.deliveries`), off unless the control plane passes `traceDeliveries: 'lake'`.

### Patch Changes

- cf6b19a: `judgeEgress` judges a call's host as its canonical name, so a trailing dot no longer gets a host past the platform deny list.

## 0.233.0

### Minor Changes

- afbf6a0: `substrat push` carries each import's declared receiver policy in the manifest's `importDelivery`, outside the permission registry, and `importDeliveryOfManifestJson` reads it back from a stored manifest.
- 469e099: The directory answers a sending broker's `subscribers` (`ControlPlaneDO.relaySubscribers`): each install in the tenant that imports the type from the caller's app, with the receiver policy its running version declares. The router's supervisor entrypoint gains a `subscribers` method, held as `relay` is, so it answers nothing yet.

## 0.232.0

### Minor Changes

- 96a37a4: A subscription to another app's events may declare its receiver policy (`events.consumes[].delivery`: attempts, backoff, jitter, ordered). The generated AsyncAPI contract states it, and a host refuses two modules that disagree on one import. The broker does not apply it yet.

## 0.231.0

### Minor Changes

- 33fcd4c: The delivery broker's queue has two moves, each recorded in Audit: resume a paused receiver now (its next send is still the one test message, and a failure pauses it again for twice as long), and send a message waiting on its retry now (its attempts kept, never ahead of an earlier message with its ordering key). The dashboard offers both on an app's Data › Delivery page to the team's owner or admin.
- 5df48d4: Give a selected Auth Server deployment a live mail broker behind an off-by-default control-plane setting. The broker reads mail intent status and kicks the existing sender through a service binding. Addresses and sign-in material stay in the issuer's journal.
- fedc0b9: The broker relay's supervisor transport contract (#3491): the service binding a pushed script will be given to reach the router (`SUPERVISOR_RELAY_BINDING`, `SUPERVISOR_RELAY_ENTRYPOINT`), the props the uploader writes into it (`supervisorRelayProps`), and the sender the supervisor names, which the router holds to its directory (`supervisorRelaySender`).
- f51992b: Track B (#3466): a scope's supervisor can check a relayed message's signed identity itself, behind `SUBSTRAT_SUPERVISOR_SIGNED_RELAY`, off by default.

### Patch Changes

- eb876b3: Report all provisioning reconcile receipt paths observed per version. A later wake receipt no longer hides evidence that the reserve pass also wrote a receipt during the pilot window.

## 0.230.0

### Minor Changes

- aa83d58: The delivery broker's queue can be read: what it still owes each receiver, each receiver's pause or slow-down and when it ends, and the oldest waiting messages with why each waits (due, retry, ordering, paused, slowed, expired). The tenant's owner or admin sees each message's content, the platform's staff do not. The dashboard shows it on an app's Data › Delivery page, above the dead letter.

## 0.229.0

### Minor Changes

- ac408ee: A container pass no longer bundles the whole of `@substrat-run/contracts`: the pass SDK reads its one
  attachment bound from the new import-free `@substrat-run/contracts/connector-attachment-limits`, so a
  pass that does nothing bundles to about 10 KB instead of about 1.1 MB. `substrat push --check` now
  bundles every container pass the way the push does and refuses one over the 5 MB cap, or one that does
  not bundle, with the push's own message; both print each pass's bundled size.
- 560f4b5: A vertical that serves its scopes through the supervisor (`substrat.entry.scopes: "supervised"`) can
  now be pushed to a control plane that says it ships the scope facet: `substrat push` carries the
  facet as a Text module, and the upload binds the Worker Loader that loads it. No control plane says
  so yet, so such a push is still refused everywhere, as before.

### Patch Changes

- 3c6fc24: A connector whose every field is optional can now be connected with them all left empty, instead of
  being refused as an empty secret. The Connect form no longer shows "(optional)" twice when a field's
  label already says it.

## 0.228.0

### Minor Changes

- 771d729: The connector call contract gains a connection-level `send` role: one message sent as a connection, with each attachment named by file and size and its bytes handed beside the call in process, answered as `connectorSendResult`. Microsoft 365's send through the email relay is now that call, made in the control plane's process; the relay still chooses the connection, reads the attachments and decides retries from the provider's status. A vertical-defined connector refuses a `send` call.

## 0.227.0

### Minor Changes

- 0bb7447: Record which path settled a provision-reconcile intent during broker-live. The optional receipt field distinguishes a broker kick from the ordinary drain and preserves the reconciliation outcome.

## 0.226.0

### Minor Changes

- 5417126: contracts: a first-party `bind` call may carry the deployment's `config`, which hosts its options resolve against (#3377).
- 466355b: A version records `bundleDigest` (never accepted from a publish request: hosts store `storedVersionInput`), the sha256 the control plane takes of the module bytes it receives at a push, before it uploads them. A staff admission records the digest it vouched for, and every upload from a version's archive script re-hashes the bytes it reads back and logs what it found. With `bundleAdmission: 'enforce'` (off by default) an upload of other bytes is refused, and so is a listed app's version pushed before the digest, at admission, promote and listing (#3612).
- 757a159: Container passes (D-85): a job declared in `substrat.jobs` with `placement: "container"` runs its passes in a platform-supplied container on a curated runtime. `substrat push` bundles each pass into the release, and the upload adds the pass box that starts the container and serves the pass its run, steps, files and end through the app's own scope host. A job may declare `publicRead` (D-86): GET and HEAD to public hosts with no credentials, capped and logged. `PERMISSIONS.md` renders each job's system grant beside the schedules'.
- 741944d: The credential-injection contract (a reference header, the resolver's answer, the ways a value is injected) and the egress gate's decision, `judgeEgress` (#3476).
- 3722dcf: A platform build can be reported to GitHub as check runs (#2957): one per stage (`substrat/build`, and `substrat/typecheck` and `substrat/test` once the project's own script ran), mapped from the build's record and written through the team's GitHub connection at `POST /source/github-check-runs` as an upsert keyed by build and stage. Summaries are the platform's own sentences; what a build printed reaches a check only on a private repository. Behind the builder's `GITHUB_CHECK_RUNS` switch, off by default, for accepted builds of a pinned revision of a GitHub project.
- b8db919: contracts: a first-party `sweep-connection` call may carry the deployment's `config` (#3377).
  control-plane-api: `sweepFirstPartyConnection` makes `sweep-connection` contract calls, the bindings, their state and the configuration in the call (#3377).
  connector-planima: `runPlanimaCall` serves `sweep-connection`, reading the provider host from the call's `config`; the kernel and contracts peer floor is now 0.217.0 (#3377).
- 3dfbdc0: Staff can read how the on-wake provision reconcile compares with the batched pass, one row per version (K-69, #3540). `GET /verticals/:slug/reconcile-parity?since=<promote>` (`readReconcileParity`, the staff client's `readReconcileParity`) counts each version's installs settled and still pending, and the receipts written in the window by the path that wrote them, under the version each receipt names. It reads the existing scope rows and admin-log receipts and wakes nothing. `PLATFORM_SWEEP_ACTOR` names the sweep's actor beside `RECONCILE_ON_WAKE_ACTOR`. The batched phase and its default are unchanged.

## 0.225.0

### Minor Changes

- 7560d7e: A declared job run's end is a kernel-authored `job.run-ended` event on the scope's outbox (D-85), written in the same transaction as the write that ends the run, so a consumer hears each end exactly once and never of an end that rolled back. Its entity is the run (`job-run`), and its payload carries the module, job, instance, status, the definition version the run started in, its numeric counters and, on a failure, its last error, never the start payload. Only runs started through `ctx.jobs.start` announce an end. `jobStartContractSuite` holds both hosts to one event per end.
- c5172a4: The connector call contract has a `reconcile` role: one of a connector's own records read against the provider and landed in the one scope that record names, scoped like a sweep (#3377). Scrive's return path (the sweep, the callback, an explicit reconcile) is now such calls, one per dispatch ledger row: the connector is handed a `ScriveReturnDoor` (its ledger and the platform's `reconcile`) and no opener, and `runScriveCall` serves `reconcile` with the ledger and that scope's doors handed beside it. `firstPartyReturnDoor` in `@substrat-run/control-plane-api` opens the connection where the row says and refuses one it cannot open before the provider is asked; `scriveReturnCalls` is what it serves Scrive through. `reconcileScriveDispatch(door, instanceId)`, `sweepScriveReconciliations(door)` and `handleScriveCallback(door, ref)` no longer take `{ baseUrl }`: the call carries it. A vertical-defined connector refuses a `reconcile` call. What a signer, a sweep and a callback see is unchanged.

## 0.224.0

### Minor Changes

- 8803a2e: A repository connected with the dashboard's one-click CI setup becomes the vertical's project repository when the vertical has none, with the branch and directory it was set up with, so a pinned revision build fetches from it (#2953). The control plane reads and sets it at `/tenants/:tenantId/verticals/:slug/repository`, held to the tenant's own verticals; an existing project is kept as it is, and the setup says which repository it builds from.
- f35dee5: The connector call contract has an `activity` role: a console's read of one connection that asks the provider, connection-level like a probe, carrying the console's `source` and `live` switches and answering `connectionActivity` (#3377). Scrive's archive read and its live join are now such calls: `runScriveCall` serves `activity` in process, with the ledger handed beside the call, and reads through the connection the call carries (`ScriveInspection.connection` replaces `open()`). The ledger alone is still read with nothing opened. A vertical-defined connector refuses an `activity` call. What the console shows is unchanged.

### Patch Changes

- 9fb1665: Include declared receiver payload schemas in AsyncAPI when the app has no declared sender payload. Invoicing uses its existing input parsers and notifications uses the platform's email-outcome schema.

## 0.223.0

### Minor Changes

- ac7d2b2: A project can have the platform build run its own `typecheck`, `test` and `lint:boundaries` scripts before a release (#2956). `"substrat": { "checks": "run" }` in the vertical's package.json runs whichever of the three it declares, as the build user after the install and the workspace build; the first that fails or runs past its limit stops the release and names the script. `{ "checks": { "skip": "<why>" } }` records the skip and its reason instead. The verdict is `origin.checks` on the version (`versionOrigin` in contracts). A project that declares neither builds as before.
- 74f641d: A prod promote of a release that changes which entitlement key its installs grant (one key dropped, another added) is now refused while a workspace it would move holds only the old key, because every operation of that workspace's installs would answer `not_found` afterwards. The refusal names the `substrat entitlements grant` that clears each workspace the caller may see. `acknowledge.entitlementChange` (`substrat promote --ack-entitlement-change`) promotes anyway (#3721).
- 21c6884: `substrat push --async-build` (or `SUBSTRAT_ASYNC_BUILD=1`) has the platform accept the build and answer at once, then follows it to its version and prints what a waited-for push prints (#2951). `POST /verticals/:slug/deploy` accepts the build when its client sends `Prefer: respond-async`, after the same pin and ownership checks, and answers 202 with where to follow it: `GET /verticals/:slug/deploy/:buildId`, readable by the workspace that pushed it. A control plane that cannot accept ignores the preference and builds while the client waits. The builder keeps the release's data-loss check and warnings on an accepted build's record. Without the flag, `substrat push` is unchanged.
- ded5691: Add `presentsRateLimitCredential(headers)`: whether a request carries the bearer or session cookie the credential rate-limit bucket keys it by.
- 2bb922f: The router records how it read the route of each request it routes (a hostname that resolves to nothing is answered 404 and recorded nowhere, as before): `routeMode` (`off`, `compare` or `on`, and `off` when the read model is not bound) and `routeSource` (`memory`, `kv` or `directory`) on its request line, and as `ROUTER_REQUEST_POINT.routeMode` and `routeSource` (blobs 13 and 14) on its datapoint. A datapoint written before reads both as `''`. `createReadModelRouteResolver` takes an optional `observe` callback that is told each resolution, `RouteResolution` and `DIRECTORY_RESOLUTION` are exported from `/routing`, and `readModelRouteRead` now reports `memory` whenever the isolate answered without KV or the directory (the route's read-model entries already in memory, or a directory answer it remembered, which may be for a route KV does not hold), keeping `kv` for an answer that read Workers KV.

## 0.222.0

### Minor Changes

- 4679062: The router records the size of each response it serves when it can tell without reading the body (a `Content-Length`, a range answer's `Content-Range` span, or 0 for a response with no body), and counts the rest as unknown. `ROUTER_REQUEST_POINT` gains `responseBytes` and `responseSize`, with the codes in `RESPONSE_SIZE`; datapoints written before read as unrecorded. The tenant metrics read returns `responseBytes`, `sizedRequests` and `unsizedRequests`, and an app's traffic table in the dashboard shows the bytes served beside its requests, with the count of unknown size beneath.

### Patch Changes

- 1641e0e: An accepted source build can now be of submitted source, not only a pinned revision (#2951). `POST /verticals/:slug/builds` (staff) takes a snapshot, and the builder keeps it in its agent's storage before it answers, so every start of the build, a restart after a reset included, stages the same tree, and the release is published as an accepted revision's is. The snapshot is dropped once the build has built, failed or been given up. `POST /verticals/:slug/deploy` and `substrat push` are unchanged.

## 0.221.0

### Minor Changes

- 1bbc33e: An accepted source build's release is now published (#2951). The builder keeps the release once it has built and hands it to the control plane, which publishes it through the same checks, upload and admission as `POST /verticals/:slug/deploy` and meters the build's minutes. A hand-over that gets no answer is tried again from the kept release, five times at most, without building again, and a repeat is answered with the version the first one published. The build record names the version and its admission in a new optional `published` field (`sourceBuildPublished`). `substrat push` is unchanged.
- 72ae27c: A source build of a pinned revision can run without a client holding the request (#2951). The builder accepts it, answers its id at once, and runs it from its agent's alarm through to an outcome on the build record it already keeps; a reset of the agent starts it again (three starts at most), and a build that waited out its vertical's queue is queued again rather than failed. `SourceBuildService.accept` is the control plane's side, and staff accept one with `POST /verticals/:slug/builds`. An accepted build's release is not yet kept or published, and `substrat push` is unchanged.
- 5b5400d: A provider-neutral calendar vocabulary (#3562): `calendarEventChange` (an event as it stands, or `removed`, keyed by `eventId`; a series arrives once with its `RRULE`/`RDATE`/`EXDATE` lines, a changed or cancelled occurrence as an event of its own naming its `seriesId` and `originalStart`), `calendarTime` (a whole day, or an instant with its offset and the zone the source named) and `taskChange` (a task as it stands, or `removed`). The iCal connector lands the first; the Google connectors will land both.
- b38a31b: A first-party connector's `sweep` call may carry the deployment's configuration (`config`), as its probes and its dispatch already may (#3377). Fortnox's poll of one scope on request is now one such call: `runFortnoxCall` serves `sweep` in process, reading its provider hosts and consent set from the call's `config` (`fortnoxCallConfig` builds it), and `sweepFirstPartyScope` opens the connection where the scope's binding says and makes the call. What a poll answers is unchanged.
- c860c25: An install of a listed app is told about the update it was given within the major its script serves, with K-33's badge and the date it landed, after its version pointer has caught up too (K-65, #3539). A release into an earlier major records the version it replaced and when (`released` on its `earlier_majors` entry); the newest major's update is the `prod` move onto what its script runs. `GET …/scopes/:scopeId/release-notice` answers `update.at`, the kernel exports `releaseNoticeVersionIds`, and the dashboard's notice names the date. No update from another major, none from before the install was created, and nothing for the installer to approve.
- 5c87f3b: The router asserts the client's coarse geo to the vertical (#3708): `x-substrat-geo-country` (ISO 3166-1 alpha-2), `x-substrat-geo-region` (ISO 3166-2) and `x-substrat-geo-continent`, read from `request.cf`, which a dispatched worker cannot read. Contracts gains `routedGeo`, `routedGeoHeaders` and `routedGeoFromHeaders`; adapter-cloudflare gains `cloudflareRoutedGeo`; vertical-host gains `readRoutedGeo`, trusted on `readRoutedNode`'s terms. No city, coordinates, postal code or network.
- fde5b4a: `signInSetupOf` takes an optional `issuerRefusal` rule, so an issuer the running app refuses reads as sign-in not configured; the dashboard passes the app's own rule and no longer calls an app's sign-in builtin when its settings did not load.

## 0.220.0

### Minor Changes

- 5d5f3ed: A module states the payload of an event it emits from code in `ModuleRegistration.emittedPayloads` (a Zod schema per type and version), and its generated `asyncapi.json` carries it, converted by the new `eventPayloadJsonSchemaOf` — the conversion an operation's `emits` goes through. The kernel exports `memberRemoveRequestedPayload`, which the dashboard states for `member.remove-requested`.
- 289cd2f: A connector call's failed answer (`connectorCallResponse`, `ok: false`) may carry the failure's HTTP `status`, its `origin` (who refused, #841) and, for the platform's own refusal, its taxonomy `code` — all optional, so an answer without them reads as before. `ConnectorCallFailed` in `@substrat-run/control-plane-api` rebuilds such an answer as the error the drain reads, and `attributeFailure` takes the origin it carries at its word. Bolagsverket answers its failures this way instead of having its throw handed back in process, and its dispatch settles as it did (#3377).
- 1aa89fd: A first-party connector call's `dispatch` (`connectorScriptCallRequest`) may carry the deployment's configuration (`config`), as its probes do — optional, so a dispatch without it reads as before. The control plane sends Bolagsverket's environment on its dispatch, so a lookup is answered from the call alone rather than from configuration handed beside it (#3377).

## 0.219.0

### Minor Changes

- 53a581f: Each vertical's generated `asyncapi.json` carries every message's payload as JSON Schema, converted from the sending operation's `emits` by the new `eventPayloadSchemasOf` — the same conversion `exportedEventSchemasOf` gives `model.json` — and a message no operation declaration states says so in `x-substrat-payload`.
- 06cf84b: D-81 for the first-party connectors (#3640): `credentialBoundFetch` can observe instead of refusing (`enforce: false`, `onViolation`), sending every request as it would be sent without it. The control plane holds every `fetch` it hands a first-party connector beside a connection's credential to that connector's declared hosts, observing by default and refusing for the providers named in `CREDENTIAL_BINDING_ENFORCE`. A connection's credential hosts are a read (`GET /tenants/:tenantId/connections/:id/credential-hosts`, `connectionCredentialHosts`) the console shows on an opened connection, and `GET /connectors/unbound-credentials` names the running versions whose vertical-defined connectors bind a secret to no host.
- 69c325b: D-81: a connector's secret field names the hosts its value may be sent to (`sentTo`), and `substrat push` and the control plane refuse one that names none or a host outside `outbound`. The `fetch` a vertical-defined connector is handed refuses a request elsewhere that carries the value, redirects judged hop by hop (`credentialBoundFetch` in the kernel). Scrive, Fortnox and Planima export where their credentials may go (`scriveCredentialHosts`, `fortnoxCredentialHosts`, `planimaCredentialHosts`), and the control plane's registrations declare every first-party connector's.
- f8dc58a: An erasure at the app a tenant's people come from reaches every app that takes its people from it (K-63). The control plane's subject erasure asks each dependent's door (`/internal/people/erase`, which `workerDoor({ people })` serves, and `devPeople().erase` locally) to remove the person's login and seat rows, the roles seated for them and their logins' links. The receipt's new `dependents` names each one and its outcome; one that does not answer is `outstanding`, kept by the platform and asked again by the scheduled pass until it answers, and never reported as erased before then.
- cf0db46: A delivery broker per (tenant, app, environment) (D-83, #3639). The scope of a named environment given connections of its own hands its messages off to that environment's broker, never production's, and every other preview or fork still hands off nothing. Production's broker keeps its name, `<tenant>/<app>`, and what it stores, with no step by anyone. Subject erasure reaches the environment's broker, and the dead-letter view, the delivery comparison, the shipped counts and the broker's telemetry name the environment, production when none is named.
- 232fb4b: A serve into a named environment is judged by the migration and permission checkpoints against the version that environment serves, not production's (D-83). A change to either is refused until it is acknowledged for that serve (`substrat environment serve <name> --version <id> --ack-permissions --ack-migrations --review <token>`), and the acknowledgement is recorded with that environment's serve alone: one given in another environment, or on a promote to production, never counts. A promote to production is unchanged.
- fadc634: A named environment can be given connections of its own (D-83, #3530 step 6), a provider's sandbox for instance, as a choice its owner makes per environment: `substrat environment effects <name> own-connections` (`PUT /verticals/:slug/environments/:name/effects`). Its scope may then store, bind, poll and charge through connections it owns, and a vertical-defined connector's routed event goes through them. It never uses the tenant's connections, which are production's, and every other outside effect stays off. Without the choice, or once it is taken back with `… none`, the environment causes no outside effects, as every preview. Production's connections and doors do not change.
- 06d2e26: The home scope (#3625, K-64): every (tenant, app, environment) has one, and `HostAdmin.homeScopeOf(tenant, app, environment?)` finds it without a scope id. Production's is the app's earliest live install in the tenant, so an existing install is its home scope with nothing to change; a named environment's is its own preview. An install (`install: true` on a provision, `POST /scopes` and the client, set by the dashboard's install and a manager's `provision-tenant`) is refused with `conflict` while the tenant already has the app's home scope. A new typed scope that names no parent is provisioned as a child of the home scope, and `provision-child` takes `parent: 'home'`. Nothing is moved into the home scope.
- 652bcd2: A plugin that takes its people from another app declares it in `substrat.people` (its master and how long it keeps an answer). `substrat push` refuses a kept time above 300 seconds and a master that `substrat.calls` does not name, and the door clamps its wiring to 300 seconds, so no setting lengthens the revocation bound (K-63).
- 0b9b689: A vertical asks for a connection bind or unbind, a connect link's revoke, and a mail-in address request, rotation or revoke by writing (#3374, K-58 step 6, decision (d)(1)): `requestConnectionBind`, `requestConnectionUnbind`, `requestConnectLinkRevoke` and `requestMailInAddressChange` in `@substrat-run/kernel` write a platform intent, the control plane's drain runs the relay's own core for the scope and the person the kernel stamped (`relayWriteIntentHandlers`), and the outcome comes back as a kernel-authored event (`connection.binding-applied`/`-refused`, `connect-link.revoked`/`.revoke-refused`, `mail-in.address-applied`/`-refused`). The mail-in address never enters the journal. The relay routes stay accepted until step 7; vertical-host's deprecation notes name the replacements.
- d7e511e: A scope runs its work due by event from its own alarm, with no scope sweeper in between (#3540). Once a pass has left that work to the alarm, the alarm runs it through the vertical's own host, the one `mountPlatformSurface` registers under the new `SCOPE_DUE_HOST_KEY`, so the host's door still holds the tenant, the lifecycle, the kill switch and the rewind hold. Until then, or when a bundle gives the scope no host, the alarm asks the sweeper, as before. The sweeper's pass stays the safety net. Behind the same switch as before (`SUBSTRAT_PURGE_DUE=event`), off by default.
- 7c1076e: Each upload records the up-calls its bundle can make with the shared credential, and the readiness report names every version that holds the credential's withdrawal back by them.
- f4e617e: A trace follows the lake's own links (#3628): beyond the events its calls emitted, the trace read follows `caused_by` through the tenant's lake, up to three rounds, so an event a consumer emitted in another of the tenant's apps is a hop even where no log line names it. An event hop carries its `eventId` and the `causedBy` it names, and the dashboard shows it under its cause. A trace older than Workers Logs keep its lines answers `expired` for the lines and the lake, instead of an empty trace.
- 7511bed: A request can be followed through its trace (#3628): `GET /observability/trace` answers every hop one W3C trace id has in a tenant, in order, with each hop's app, scope, outcome and duration and no payload: the router's request, each app's operation, a call from one app into another, the calls each made, the events it emitted (from the lake) and the delivery broker's handoff and deliveries. Each source says whether it was read, and a hop not received yet is listed with how many arrived. In the dashboard, a request in Logs offers "Follow its trace".

## 0.218.0

### Minor Changes

- c35d74d: Child scopes on the pure host (#2995, K-64): a `provision-child` intent writes a scope's parent link, `getChildScope` lets a parent's host code call a child as a person, archiving or reaping a parent takes its children with it, and the Durable Object host refuses a parent link until it keeps one.
- 2ede5c9: A named environment can serve from a script of its own (D-83, #3530 step 4), so it can run another version than production without its data being copied on every push. `substrat environment serve <name> --version <id>` (`POST /verticals/:slug/environments/:name/serve`) uploads the version onto the environment's own script and moves its preview's data there once; every later serve, `preview create --tag <name>` included, replaces that script in place and moves only the version. `substrat environment rm <name> --delete-data` deletes an environment with its data. Production's script, installs and channel do not change, and a command that names no environment still means production.
- 70ec2b4: A schedule may declare `due: 'event'` (#3540, K-69): the operation that creates its work writes when it is due with `ctx.scheduleDue`, every run clears that date and writes the next, and the scope's alarm runs it through the sweeper's new `runScopeDue`. Until it has run once under that form, and wherever the switch is off, its `cadence` decides as before. Behind the same switch as purges due by event (`SUBSTRAT_PURGE_DUE=event`, `purgeDue: 'event'`), off by default.
- 160b373: Scope types on the Durable Object (#2993): one `ScopeDO` class fixes a scope's type in its own storage at provision and runs on each scope only its type's modules. The hosted host records the type in the directory, `provisionScopeLocal` and `/internal/provision` take a `scopeType` (answered back once fixed), and a copy or a sibling takes its source's type. A scope's record carries `scopeType` when it is not `home`. On both hosts, a role that a vertical declares on other scope types only is refused at the scope-role doors.
- 8cfaf7c: Scope types at push and promote (#2993 part 4). The permission registry a push carries now includes the vertical's declared scope types (`registry.scopeTypes`, left out when it declares none, so no existing permission digest moves). `substrat push` and the control plane refuse types that do not hold together, a type naming a scope store `runtimeNeeds.scopeStores` does not declare, and a declared scope store no type names. A module-less coordinator judges a provision of a vertical's typed scope by the types its deployed version declares, and records the type. A promote, or an in-place serve, of a version that leaves out a type some scope of the vertical holds is refused, whatever is acknowledged. The permission diff lists each scope type that changed, and `substrat promote` names the scope types each migration runs on.
- f1c0632: `substrat serve` runs a vertical's generated worker entry locally, in workerd under the project's own wrangler, as the platform runs it: one scope provisioned and seated with its sample world, sign-in at the dev issuer, and mail written to `.data/outbox`. The Todo demo runs this way and no longer has a node dev server. Contracts exports the dev node's ids the generated entry answers from (`DEV_NODE_TENANT_ID`, `DEV_NODE_SCOPE_ID`) and the outbox mail files (`outboxMailOf`, `outboxMailSettlement`), which adapter-sqlite's `devMailOutbox` now writes through.
- 05279ae: A scope-store call needs a proof an operation minted (K-64, #2996). A vertical declares the permission key each store operation is called under on its permission surface (`definePermissions({ stores: [{ binding, operations: { <operation>: '<key>' } }] })`); the keys are in `PERMISSIONS.md` and the permission digest, and `substrat push` refuses a declared scope store with no keyed operation. An operation calls `ctx.storeProof(binding, operation)`, which checks the key and records a proof in its own transaction, and host code passes it as the third argument of `getScopeStore(...).invoke(operation, input, proof)`. The store's door spends it on the scope's queue before the call (one call, by the same principal, within a minute) and refuses a call without one; the router refuses a call that carries none. Breaking for a caller of `StoreStub.invoke`, which now takes the proof.

## 0.217.0

### Minor Changes

- fd1e996: An app has environments (D-83, #3530 step 3): production, which every app has and which is what runs today, and each name its owner puts on a tagged, pinned preview. `substrat environment ls`, `add <name>` and `rm <name>` and `GET/POST/DELETE /verticals/:slug/environments` list, name and unname them; `HostAdmin.listEnvironments` answers production first with no step by anyone. A named environment's preview stays pinned and is not reaped until the name is taken off. A command that names no environment still means production.
- 18dfdd1: The broker relay's scope ends (K-74, #3492): `relayScopeEnds(doors)` makes a relay's `exports`, `local` and `resume` from a host's own doors. A pushed event is read through the producer's own export read, applied through a pushed import that journals by event id and moves no watermark (so the pull path finds it a duplicate, and an event pushed ahead of an earlier one never makes the pull path skip that one), and a request's outcome is handed to its record operation, run as the system of the module the resume target names, under one idempotency key per request.
  `SqliteScopeHost` and `CloudflareScopeHost` gain `deliverPushedToPeer` and `relayScopeDoors`; the Cloudflare host also `importPushedLocal`, over the ScopeDO's new `importPushed`. Nothing is wired in a deployment yet.
  `ResumeTarget` now names its `module`. Contracts: `pushedImport`, `relayEventBody` and `relayResumeInput`.
  `brokerRelayContractSuite` takes `{ scopes: true }` and a fixture's `scopes` (`setUpRelayScopes`, `relaySenderMod`, `relayReceiverMod`); `createRelayTestNetwork` gains `useEnds`. Both adapters run the suite once more over real scopes.
- 03cfce7: An emitted event type can declare how it is delivered (`events.emits[].delivery`: an ordering key, a time to live, whether a repeat is safe), and a scope's handoff carries it to the delivery broker on both hosts. A message past its time to live goes to dead letter and is not resent. Each vertical's events and their delivery policy are generated into an AsyncAPI document.
- eca063b: A connector call role for a whole connection (`sweep-connection`, #3376): a vertical-defined connector may define `sweepConnection`, which reads the provider once for every bound scope and answers what each scope lands; the platform lands it in each scope's own deployment. Used only when each connection is swept from its own alarm (`CONNECTOR_SWEEP_OWNER=connection`, off by default).
- 5a7c352: A provider consent round started from an app is asked for by writing (K-58 step 6, #3374). The operation calls `requestConnect(ctx, { provider, returnUrl?, subjectRef?, ttlSeconds?, owner? })` after its permission check, and the worker redirects to `connectRequestUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId })`, the platform's own page, which reads the request out of the scope, spends it once and starts the round. No platform credential is used. `requestConnectUrl` is deprecated; the route it calls stays accepted until K-58 step 7.
- d99ca35: contracts: `DEV_OUTBOUND_ENV` and `devOutboundOf`, the declared outbound hosts `substrat dev` hands a dev process.
  vertical-host: `localConnectorCalls`, `heldToOutbound`, `connectorDoorOf` and `mountConnectorCalls`, so a local run calls a connector through the routes a deployment serves, held to the declared hosts.
  control-plane-api: `devConnectorPlatform`, the control plane's connector proxy run over a dev server's SQLite host.
  cli: `substrat dev` hands the dev script `substrat.outbound` as `SUBSTRAT_DEV_OUTBOUND`.
- 7585f4b: contracts: the connector recording format, `scrubRecording`, `DEV_CONNECTORS_ENV` and `devConnectorModeOf`.
  adapter-sqlite: `devConnectorNetwork`, a local connector run's network: live, recorded to `.data/`, or replayed from a recording.
  cli: `substrat dev --connectors record|replay`, and `substrat recording scrub` to make a recording fit to commit.
- d3fd2fe: An email intent can ask for its message to be cleared once it settles (#3568). `requestEmail` takes `clearOnSettle: true`, and `clearAlso` naming `fromName`, `attachments` or `about`. When the send is sent, refused, dead-lettered, settled inert on a preview or settled "not carried" by a copy, the kernel replaces its `subject`, `html` and `text` (and those fields) with a `_substratCleared` marker, in the transaction that records the outcome. The row keeps who asked, to whom, when and how it ended. A flagged intent is handed to the delivery broker already cleared. Kernel: `clearedEmailPayload`, `clearSettledEmailIn`, `CLEARED_EMAIL_MARKER`. The control plane's email handler accepts the new fields; deploy it before a vertical sends them.
- d8fbc54: A listed app takes no breaking promote within its major (K-65, #3539). A promote of a listed app is ranked by the rules `substrat changeset` writes with, and one ranked major, or one that cannot be ranked, is refused unless its semver major is greater than the version it replaces. No acknowledgement passes it, and a private app's promote is not judged.
  `@substrat-run/model-view/bump` is the classifier, moved from the CLI so a host can import it; `@substrat-run/cli` re-exports it unchanged.
  `substrat push` carries the vertical's `model.json`, `openapi.json` and `PERMISSIONS.md` verbatim in the manifest's new optional `artifacts`, and leaves them out with a warning when the stored manifest would pass the size bound. The control plane keeps them for a listed vertical only.
  Kernel: `releaseWithinMajorRefusal`, `breakingWithinMajorRefusal`, `majorOf` and `releaseArtifactsOf`. Both hosts refuse in the unit that moves the channel, where the listing is read. Contract tests: `listedReleaseContractSuite`.
- ad571cd: MCP: a tool can answer with image content. Declare the output field with `mcpImage` and name it in `mcp: { images: [...] }`; `mountOperations` sends it as an MCP image block ahead of the text block. PNG, JPEG, GIF and WebP, at most 1 MiB per image and 4 MiB per request, refused rather than cut. Other tools answer as before.
- 2997564: A vertical may declare scope types on `definePermissions` (`scopeTypes`): each type's modules, roles, stores, child types and reach, checked at load; `scopeTypesOf` resolves one implicit `home` type when none is declared (#2993).
- 47b178c: A listed app's new major is served from a script of its own, beside the major it supersedes (K-65, #3539 part 2). The control plane's promote uploads it as a fresh script, `<stem>_m<major>`, and records the script the app was served from as an earlier major, with its end date: 90 days after the new major's first serve, or the later date stated with `substrat promote --earlier-major-ends <date>` (`earlierMajorEndsAt`). Every install of the earlier major stays on its script, with its data, and dispatches under that version's outbound hosts, peer calls and stores; new installs are born on the new major. An app that never releases a second major keeps its one script and name. This lifts the `new_major_unserved` refusal for a version the control plane can serve that way; a release into an earlier major than prod's is refused with `earlier_major_release`.
  Contracts: `Vertical.earlierMajors`, `earlierMajor`, `MAJOR_END_MIN_DAYS`, and `VerticalServingState.earlier`. Kernel: `HostAdmin.promoteVersion`'s `servesMajors`, `setVerticalServing`'s `supersede`, `ServingPointer.earlier`, `majorEndsAt`, `majorEndRefusal`, `earlierMajorsOf`, `supersededMajorsJson`, `SCRIPT_SERVING_VERSION_SQL`, `ON_EARLIER_MAJOR_SQL`, `EARLIER_MAJOR_RELEASE_REASON`. Control-plane client: `promoteChannel`'s `earlierMajorEndsAt`. Control-plane API: `majorServingRefFor`.
- a7adfc9: contracts: the store envelope's version 2 (K-67) adds the actor line after the operation: `app` or `person:<kid>:<hmac hex>` for the caller audience, `platform` for the platform audience. `verifyScopeStoreCall` accepts both versions, and signers still send version 1 unless told otherwise. `SCOPE_STORE_ACTOR_HEADER` names the header on which a store entry hands its driver the actor.
  control-plane-api: both store entries, TypeScript and Python, accept both versions and hand the driver a version 2 call's signed actor on `x-substrat-store-actor`. No header the caller sent reaches the driver, so a version 1 call arrives with no actor.
  control-plane: ships the uploader that gives a store script the entry that verifies both versions.

## 0.216.0

### Minor Changes

- 0c989be: The delivery broker's dead letter can be seen and acted on (#3474). A team's owner or admin finds an app's undelivered messages under Data › Dead letter, with each message's content and the receiver's error, and can resend or discard each one. Platform staff see the same entries on the console's scope page, without content. The control plane decides who sees content: only the tenant's own credential gets it, and a staff read never does. A resend or discard writes an admin-log row (`resendBrokerDeadLetter`, `discardBrokerDeadLetter`), and a read writes an access row. vertical-host serves the doors at `/internal/broker/dead-letters` (plus `/resend` and `/discard`) when a deployment passes a `deliveryBroker`. A deployment without one answers 404. A new dashboard key, `dashboard:manage-dead-letters`, is held by owners and admins.
- dd02b09: The delivery broker records the trace a message was committed under and counts exactly what it does (#3474). Each message keeps the invocation that wrote it, plus the W3C trace id of the request whose commit handed it off. A backlog row from an earlier commit is never stamped with a later trace. Receipt, delivery, retry and dead-letter points now carry that trace, and the dead-letter view shows it. The broker also keeps exact per-day counts: received, delivered, retried, dead, resent, discarded and expired, per scope, channel and receiver. Each count is written in the same transaction as the decision it counts. With a `SUBSTRAT_BROKER_LAKE` Pipelines binding, the broker ships the counts to the lake at most every five minutes from its alarm. A day is kept for 62 days once shipped, and for 400 days at most. `counts()` reads them, and `BrokerLakeSink` is the seam. Nothing binds the stream yet. This adds broker schema step 5: two message columns and a counts table.
- 2f73fad: The control plane answers `GET /source-builds/toolchain` — the CLI and contracts versions the hosted builder builds with — and advertises it as the `source-builder-toolchain` platform feature, so a deploy can wait for the builder its release ships (#3503).
- da60535: The delivery broker in shadow beside the drain, and a switch that makes it the real path for a tenant (K-74, A5, #3471). Both switches are per tenant and off by default.
  A scope hands off only while the control plane tells it, on its wake's answer, that its tenant is in shadow or live; going on starts after what the scope already holds. In shadow the broker delivers every message to a recorder that keeps ids, types and times, never a body, and nothing else runs. Live, intents are also owed to a receiver that asks the platform's drain to run them; events keep their existing path. Which receivers a message is owed is fixed by the mode it was handed off under, so switching either way with messages in flight loses none and runs none twice.
  Kernel: `ShadowRecorder`, `compareDeliveries`, `liveIntentReceiver`, `receiversFor`, `witnessQueries`, `DELIVERY_HANDOFF_ENV`; `DeliveryBroker.handOff` takes the mode and the comparison window's start; step 5 of `BROKER_SCHEMA`.
  adapter-cloudflare: `definePlatformDeliveryBrokerDO`, registered by `defineScopeDO` for the class the platform supplies; `applyDeliveryMode`, `deliveryWitness` and `intentDeliveryState` on the scope; `SUBSTRAT_DELIVERY_HANDOFF=always` keeps the earlier behaviour for a script with no control plane. adapter-sqlite: `deliveryHandoff`, `applyDeliveryMode`, and the shadow options on `InProcessDeliveryBroker`.
  control-plane-api: the uploader supplies `SubstratDeliveryBrokerDO`, bound as `SUBSTRAT_DELIVERY_BROKER`, to a version whose kernel registers a broker, decided at push and recorded as `platformBroker`; `GET /delivery-broker/comparison` reads a tenant's comparison for staff. vertical-host answers it at `/internal/delivery-comparison`.
  The control plane reads `DELIVERY_BROKER_SHADOW` and `DELIVERY_BROKER_LIVE`. `brokerShadowContractSuite`, run by both adapters.
- 33d7f4e: The directory lake gets a projection of each admin- and access-log row: ids, statuses and counts are kept, and typed text, names and outside identifiers are left out (#3481).
  The access log's methods are a closed list, `ACCESS_LOG_METHODS`, and both hosts record only those.
  The admin log is no longer pruned to its window, and the directory answers its history even when lake reads are on.
- 80a2aa4: Every table walk leaves out the tables a runtime keeps for itself: `_cf_*` and now `_litestream_*`, which celld adds to every Durable Object and Litestream to a replicated SQLite file (#3499). They are not listed, counted, dumped, loaded, dropped or measured by the data-loss fence. A migration or `ctx.sql` statement creating a table under either prefix is refused. contracts exports `isRuntimeTable` and `RUNTIME_TABLE_PREFIXES`.
- ac1eb7b: An installed app with no sign-in configured no longer looks healthy (#3462). Contracts adds `signInSetupOf`, which judges from an install's configuration whether it can sign anyone in, the way `@substrat-run/vertical-auth` selects its provider: a delivered `substrat:auth` issuer, or `AUTH_PROVIDER=oidc` with an `OIDC_ISSUER`. It applies to a vertical that declares `AUTH_PROVIDER`; a secret setting counts by presence, through `SECRET_SETTING_PRESENT`. The dashboard uses it to show such an app as **Needs setup**, with the remedy, in the Apps table, on the app's page and on its Settings → Identity card. The install form warns before an app is created without an issuer.

## 0.215.0

### Minor Changes

- c4253aa: Broker to broker and request-reply (K-74, A3): a delivery broker given a `relay` hands each event it holds to every subscribing app's broker through the router, once per app, and takes theirs; each hop drops a repeat by message id. An event crosses only as the producer's own export read releases it (`exportOneVia`), and an app with no broker yet is a settled hop, not a retry.
  A request records who waits for it and until when; its reply is paired once and handed to a resume target, and a reply at or after the deadline is refused and logged. `BrokerRelay`, `RELAY_SUBSCRIPTION`, `BROKER_WAIT_MAX_MS`; the relay's tables are step 4 of `BROKER_SCHEMA`, and a subject's erasure in the broker reaches the requests, replies and failure texts it keeps there, and screens what arrives after.
  Contracts: `relayMessage`, `relayHandoff`, `relayEnvelope` (K-66's caller lines), `relayAnswer` and `BROKER_RELAY_PATH`, which the router may sign.
  `InProcessDeliveryBroker` and `defineDeliveryBrokerDO` take `relay` and expose `acceptRelayed`, `request`, `reply`, `waitOf` and `relayHops`. vertical-host's `/internal/broker-relay` door takes a `deliveryBroker` dep, and answers 404 without one.
  `brokerRelayContractSuite` and `createRelayTestNetwork`, run by both adapters. The platform entry is re-emitted for the new router-signed path.
- d923f9b: The lake drain can seal each event's personal data under its subject's own key, so an erasure reaches the lake copy (#3464, K-37 limit 6). `drainScopeEvents` takes `sealEventPayloads`. With it set, every classified payload is sealed through `sealSubjectPayloads` in one call per batch, and ships in the backup cell's `{"__sealed": …}` shape, which contracts now publishes as `lakeSealedPayload`. A tombstoned subject's payload ships as `null`, and a seal that fails ships and stamps nothing. The control plane turns it on with `LAKE_PAYLOAD_SEAL=on`, which is off by default, for the pass and a scope's kicked drain alike. `createSubjectKeys` reads a batch's keys in one call (`SubjectKeyRecords.readMany`, which both adapters fill). It also re-reads after minting, so a sealer that loses the insert to another sealer uses the stored key, and one that loses to a shred refuses.
- 0516ad7: Workers observability volume is measured per app and installation (#3358): with `OBSERVABILITY_VOLUME_ROLLUP=on`, the daily cost rollup reads each day's log lines and spans per script from the telemetry query (`createObservabilityVolumeReader`), with the tenant and scope a stamped line names and the stored size in bytes, and records them as `log_events`, `log_bytes`, `span_events` and `span_bytes`. A line naming a scope the directory holds and that scope's own tenant is attributed to that installation (`line`); the rest goes to the app's owner. Measured, not billed yet.
- 5db4c15: Workers trace rates are a per-app setting (#3358): `HostAdmin.setVerticalTraceSampling` stores an app's rate for its serving script and for its preview scripts (`traceSampling`, `previewTraceSampling` on the registry row), its owner sets them from the dashboard's Settings → Tracing, and each upload declares the higher of the app's rate and the environment's default (`effectiveTraceSampling`; `VERTICAL_PREVIEW_TRACE_SAMPLING` joins `VERTICAL_TRACE_SAMPLING`). The egress report asks about the serving script too, and lists the scripts that recorded no span (`unobserved`, `spansRecorded`), so an untraced app reads as not observed rather than clean.
- 1c3b47f: `RUNTIME_BASELINE` advances from 2026-06-01 to 2026-08-06: a vertical built with `substrat.runtimeNeeds` gets the newer compatibility date on its next push (#636).
- 5f58671: A store-driver approval names the release's foundation version beside its schema (#3175). This is for a driver that rewrites its level-0 foundation in place when it wakes a store. `substrat store-driver approve` takes `--foundation <n>`, the approval records it and keeps it fixed for those bytes, and the approval result and `store-driver status` show it beside the current good release's. `substrat.selfcheck` may answer `foundation`, and the canary refuses a release whose reported foundation differs from the approved one. A rollout, rollback, return or script build that would lower the foundation a script runs is refused, as it is for the schema. A driver with no foundation leaves the field out.
- cc4a402: `getSystemAttachments` now has `remove`, so a module's system principal can delete a file whose retention period has ended. The remove is checked against the target's write key, or its new optional `removePermission` (which admits a remove but not an upload), and its `attachment.removed` event names the module. `systemAttachmentRemoveContractSuite` holds both adapters to it.
- 7dcef43: Speech-to-text calls are metered (#3321): `createModelHost(...).transcribe` runs a transcription on the Workers AI binding through AI Gateway and records one `ModelUsageLine` counting the audio bytes sent (`unit: 'audio-byte'`, `quantity`), priced from the new unit rate card at a stated bytes-per-second basis. The line and the model-usage ledger carry `unit` and `quantity`, NULL on token lines.

## 0.214.0

### Minor Changes

- fdfcc48: A store can now connect its own Fortnox company. When each install of an app is a store that keeps its own books, the app starts the consent round from the store with `owner: 'scope'` (`requestConnectUrl`), and the round ends in that install's own connection, bound to that install alone, so each store lands only its own company's ledger. A re-consent of the same company from the same store rotates its connection, and the same company connected from another store is that store's own. The dashboard lists the connection on its install's Integrations tab, marked as its own, and disconnecting it stops only that store's sync. A Fortnox connection made from the dashboard or a connect link stays the tenant's, as before. In `@substrat-run/control-plane-api`, the connect-url relay takes `owner: 'scope'`, and `POST /tenants/:tenantId/connections/consented` stores and binds a scope's own round after verifying its signed state.
- d419e56: After a promote, a scope now asks for its provision reconcile on its next wake instead of waiting for the batched pass (K-69, step 5 of the tenant-scale RFC). The first time a scope object runs its migration pass on a version it has not asked about, it writes one `provision-reconcile` intent into its own journal, once per version, never from a copy, never after a failed migration, and never into a full journal. The response that woke it flags a drain, and the control plane reconciles the scope against the version it runs if the directory says it is behind, with the batched pass's own rule, reach and receipt. `PROVISION_RECONCILE_ON_WAKE=off` turns the handler into a no-op, and the batched pass (`PROVISION_RECONCILE_BATCH`) stays on beside it for now. Staff read how far a vertical's installs have come at `GET /verticals/:slug/reconcile-progress`, idle installs included, and the console shows it on the vertical's page. Contracts adds `PROVISION_RECONCILE_KIND`, `provisionReconcilePayload`, `provisionReconcileResult` and `reconcileProgressReading`. The kernel adds `provisionReconcileTarget` and `reconcileProgressOf`, and refuses `provision-reconcile` from module code. The control-plane API adds `provisionReconcileHandler`, `reconcileOnWakeEnabled`, `readReconcileProgress` and the staff client's `readReconcileProgress`.
- 72300c5: Platform usage prices each day per meter (`wouldCostByDimension`, for the day and for each app in it), and the dashboard's Billing chart opens a breakdown of what a bar went on when you hover or focus it.

## 0.213.0

### Minor Changes

- b6ac54e: The directory can prune a captured data set to its 35-day window once the lake provably holds the rows (K-70), behind a switch that is off by default and only for data sets whose history is read from the lake.

## 0.212.0

### Minor Changes

- 7506838: The directory gets an outbox to the lake for its own logs and meters (K-70): capture per data set, off by default, written in the same transaction as each row, drained by the scheduled pass, and a dry-run-first backfill of the rows it already holds.
- f7dae19: The admin log and a tenant's export can read history before the directory's 35-day window from the lake (K-70), behind a switch that is off by default and has a compare mode; a staff read of the lake's directory table is recorded in the access log.

## 0.211.0

### Minor Changes

- 48f81c6: A hosted vertical's connector deliveries now go out within seconds of the commit, and a large backlog drains instead of being dead-lettered (#3365). Routed connector deliveries have a room of their own (`MAX_PENDING_CONNECTOR_DISPATCHES`), so module intents and sweep reports no longer take their slots. A delivery that finds the room full is no longer counted as an attempt. It stays due, and the scope asks for a drain. The control plane runs a kicked drain in a per-scope object (`PlatformDrainKickDO`) rather than the router's `waitUntil`. The drain re-lists and refills until the backlog is gone, and runs again while more remains. The scope's sweeper pass and a connection being connected or rotated each ask for a drain. Staff can re-drive a failed connector intent or a dead-lettered executor delivery with `POST /tenants/:t/scopes/:s/redrive`, audited as `redriveDelivery`.
- f2df1c8: The daily directory copy can read its append-only and log tables by reference instead of copying them into a snapshot first (`DIRECTORY_BACKUP_BY_REFERENCE`: `off` by default, `verify`, `on`), and every copy now records the directory's point-in-time-recovery bookmark.
- d909214: A daily stale-scopes report finds the scopes nothing will clean up. Once a UTC day the platform sweep lists, from the directory alone: live scopes whose tenant is not active or whose vertical is gone, active primary scopes no hostname or peer binding reaches, scopes stuck provisioning, forks and previews with no expiry or past an expiry the GC has not reaped, and archived scopes with no archive date. It also lists active primary scopes with no routed request in 30 days, judged from the daily request rollup and only once the rollup covers the window. Each finding keeps when it was first and last seen. Staff read them at `GET /stale-scopes`, and the console lists them on the Scopes page. The report moves nothing. Contracts adds `staleScope`, `staleScopeTake`, `staleScopesReading` and `staleScopeFindingKind`. The kernel adds the `staleScopes` sweep option and the optional `HostAdmin.recordStaleScopes`, `listStaleScopes` and `listStaleScopeTakes`, which both adapters implement.
- e50545c: A W3C trace id now follows a request across every app it touches. The router continues the incoming `traceparent` when it is well formed, and starts a new trace when there is none or it is malformed. It puts the trace on the request it dispatches and names its id as `traceId` on its own request line. The trace goes on to every call the platform makes for that request: peer calls, store calls and connector calls. Each hop continues it under a new span. The invocation line has an optional `traceId`, so one request can be followed across apps, and a `ctx.log` line joins it through its `invocationId`. A trace id is a correlation id only and grants nothing. A caller's `tracestate` reaches the routed app only beside the trace it belongs to. No platform hop after that carries one, and a call to a third party gets no trace header from the platform. Contracts adds `TRACEPARENT_HEADER`, `TRACESTATE_HEADER`, `parseTraceparent`, `traceIdOf` and `nextTraceparent`. The kernel adds `currentTraceparent`.
- d4b2c07: contracts: the wire envelope's version 2 (`substrat-wire/2`, K-66) adds the caller app, caller scope and actor lines. `verifyWireEnvelope` accepts both versions and refuses a version 2 caller row that does not fit its target (`caller`); signers still send version 1 unless told otherwise. `wireVerifiedCallerOf` reads what a verified version 2 call signed, and `wirePersonActor` binds an `onBehalf` token. The capability record's `envelope` may now be `2`.
  control-plane-api: the platform entry verifies both versions, hands a verified version 2 call's caller and actor to the vertical in the isolate (never a header), and writes the envelope version on its wire line. An upload records `envelope: 2`; the fleet walk reads an unrecorded script's version from its own entry.
  vertical-host: `/internal/vertical-invoke` refuses a call whose body disagrees with the caller and actor its verified version 2 envelope signs, a different `onBehalf` token included.
  control-plane: ships the uploader that gives every pushed version the entry that verifies both envelope versions.
  contract-tests: the capability record suite accepts `envelope: 2` and refuses a version no entry verifies.

### Patch Changes

- ae9dfd2: Subject access now pages a declared entity's rows by primary key instead of by offset, so a row written or deleted while a package is being read no longer repeats or skips another of the person's rows. An entity's erasure declaration carries its primary key, derived from the model. A manifest derived before that still parses, and its rows are paged by offset as before. Each page's records and each package's records now say how they were paged (`paging: 'key' | 'offset'`), so a package can state when its paging was not stable against writes.

## 0.210.0

### Minor Changes

- 5c87d2a: A preview's Cloudflare cost now reaches the team whose preview it is, back to the first day the cost rollup holds (#3353). A preview script copies data only through the directory's copy ledger, which records each copy before its data is written and outlives the script, so an object in a reaped preview script is charged to the one team the ledger names for it, as the new `copy` attribution. Rows the rollup stored without a team are attributed the same way with the next day it records. A script whose copies belong to more than one team, and a live script, stay unattributed, and a recorded object id still takes over.

## 0.209.0

### Minor Changes

- fa85e62: Platform usage counts what it was missing (#3316). The entry the platform uploads in front of every vertical now names a scope's Durable Object when the vertical cannot, so a preview fork's rows are charged to the team whose preview it is rather than left unattributed. This holds for every script uploaded after the release: a vertical uploaded before it is attributed once it is pushed again, and a fork already reaped stays unattributed. The daily cost rollup also reads Cloudflare Containers usage — CPU, memory, disk and egress — and the builder labels each sandbox with the team it runs for, so builder time appears on that team's Billing page. Days already read before the release gain container rows only through the staff backfill (`POST /meters/cloudflare-costs/containers`).

## 0.208.0

### Minor Changes

- 188d7a2: Platform usage, priced (#3316): the Billing page shows per day what a team's apps used of the platform and what it would cost at the platform's price, by app and live or preview, marked not charged. The console shows staff each tenant's cost, markup and price per day, with its costliest verticals, its preview share and the unattributed residual.

## 0.207.0

### Minor Changes

- ef699c1: Sweep runs gain the `connector-attempt` kind and the `started` outcome, which a scope-drained batch may not carry.
- 98e8423: Preview forks can copy less than all of prod (#3232). `substrat preview create --sample <n>` copies the newest n rows of each table, among those whose parents it copied, and the events, attachments, grants and links about them. `--max-rows <n>` counts the rows a fork would copy before it starts and refuses it above n, with the count and the largest tables; `--sample-over-cap <n>` copies that sample instead. The generated deploy workflow passes them from the `SUBSTRAT_PREVIEW_SAMPLE`, `SUBSTRAT_PREVIEW_MAX_ROWS` and `SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP` repository variables; unset, a preview copies prod whole as before.

## 0.206.0

### Minor Changes

- 5244ed9: The platform keeps what Cloudflare bills it for, per tenant, vertical and scope: a daily cost rollup reads each closed day of Workers CPU, Durable Object requests, rows read and written, storage write units and duration from Cloudflare's analytics, with the 95% confidence interval where a dataset is sampled, and attributes each row through the directory (a Durable Object to the scope whose object id the directory recorded, a script to its vertical, version and owner on that day). Quantities only, no price. Each scope's object id is learned from the script that holds its data (`/internal/scope-object-id`), and staff read the rollup at `GET /meters/cloudflare-costs` and load an older snapshot day at `POST /meters/cloudflare-costs/days`.
- 03d8f69: The markup schedule (#3316): what a tenant is charged over cost is now data in the control plane, a default plus dated overrides per tenant, billed dimension and kind, set by staff and recorded in the admin log. Prices are computed at read with the decimal helpers; the model ledger and the builder studio price model calls from it, at today's 30%.
- 866be58: Model usage is reconciled against what Cloudflare saw (#1054). Each closed UTC day of the model usage ledger is compared, per tenant, scope and model, with AI Gateway's analytics (the five attribution keys ride as gateway metadata) and Workers AI's. Each row is matched, a discrepancy (fewer successful gateway requests than ledger lines, or a cost difference beyond $0.01 and 10%), ledger-only, or gateway-only. A gateway-only row is a call no ledger line accounts for: the model host never raised a `model-usage` intent. Gateway calls with no attribution, calls for a tenant this directory does not hold (another environment in the same account), and Workers AI calls that went through no gateway (estimated at $0.011 per 1,000 neurons) are totalled beside the rows. The ledger is never corrected from either source.

  - contracts: `modelReconciliationDay`, `modelReconciliationRow`, `modelReconciliationStatus` and `modelReconciliation`, and the `model-reconcile` sweep-run kind.
  - control-plane-api: `reconcileModelDay` (the fold), `createCfModelCostReader` (one GraphQL read per day; it refuses an answer at the 10,000-group ceiling rather than reconcile part of a day), `reconcileModelDays`, `runModelReconciliationPass`, and the staff-only `GET /model-usage/reconciliation?since=&until=` (closed UTC days, at most 14, computed on request; 501 without a cost reader).
  - control-plane: the scheduled pass reconciles each closed day once, two days a pass and seven days back. It files each gateway-only row, each discrepancy, and the day's no-gateway Workers AI total as staff ops-failure rows with no tenant (`sweep.model-reconcile`), and writes a `model-reconcile` sweep-run row per day. Production only, through the checked-in `MODEL_RECONCILIATION` var.
  - console: Sweep runs can filter to "Model reconciliation".

## 0.205.0

### Minor Changes

- d7a79e5: Pull request previews are on request by default. Each preview forks prod's data, which is billed per row written, so previewing every push to every PR is now something a repo asks for. The generated deploy workflow defaults to `previews: 'on-request'`, and `substrat init --ci github` writes it unless you pass `--previews every-pr`. In the dashboard, setting up a repo commits the on-request workflow unless Preview every PR is ticked. That now includes a repo whose workflow was already committed, and one linked before the choice existed. Only a repo where somebody chose every PR on an earlier run keeps it. A workflow already committed keeps previewing every PR until its deployment is updated.
- af44e9e: Pull request previews can be opt-in. The generated deploy workflow takes `previews: 'on-request'`, which previews only a PR labelled `preview`, and contracts adds the "No preview yet" comment it pairs with. `substrat init --ci github --previews on-request` writes it. In the dashboard, a repo set up for the first time previews on request: each new PR's comment links to a Build preview page that labels the PR through the GitHub App. Two kinds of repo keep previewing every PR: one linked before this change, and one whose deploy workflow was already committed when it is set up (by hand, or before repo links existed). The setup card's Preview every PR switches between the two.
- b83cf97: Subject access (D-74), the door: `POST /tenants/:t/scopes/:s/subjects/:id/access` returns one person's package (their events and records, other people masked, recipients marked not available) with an HTML page, and records a `subjectAccess` admin row holding counts and the request's reference. A team's owner or admin runs it from a new Personal data section of the app's Data tab, behind `dashboard:subject-access`, and Audit shows it under their name.
- 95a6184: Subject access (D-74), the read: `HostAdmin.readSubject` pages what a scope holds about one data subject, every event keyed to them and the rows of each declared entity, matched by the predicate erasure uses. A partial `subject_id` index serves it and erasure, and `subjectAccessContractSuite` holds the read to the shred's counts on every adapter.

### Patch Changes

- dccd345: contract-tests: `commerceSourceSuite`, the behaviour every commerce-source connector shares, now exported; a product sold without variants is checked as one untitled variant, whatever id the store gives it.
  contracts: the commerce-source vocabulary's notes name Shopify beside WooCommerce, and say a single variant's id is the store's to give.
- 3b8ba29: Platform sign-in can no longer leave an Auth Server holding a relay secret the relay has rotated away: overlapping reconciles take turns to hand out a secret, each secret carries a generation the install checks, and an install holding a dead one gets a fresh one on its next reconcile.

## 0.204.0

### Minor Changes

- dd3c1ad: Connecting Microsoft 365 now asks how it signs in, as one explicit choice: a client secret (the quickest, and the default), a platform-generated certificate (the most secure: its private key never leaves the platform), or your own certificate. An empty client secret no longer quietly means "generate a certificate", and rotating starts on the method the connection uses, keeping a secret or key left empty. A client secret takes an optional end date, the one Entra shows, and the connection warns from 30 days before it. Your own certificate is its private key and the `.cer` your Entra admin already uploaded: checked to be one RSA pair, sealed with the connection, shown by thumbprint and end, never renewed by the platform, and warned about from 30 days before it ends; replace it with a new pair or switch to a generated certificate without stopping mail. `ConnectionCertificate` gains an optional `supplied` flag.

### Patch Changes

- 0e9e717: Platform sign-in registers installs of the standard Auth Server again: its installs are bound to the platform workspace's lineage, which the social relay's allowlist now names beside the bare slug.

## 0.203.0

### Minor Changes

- f1f01b0: Add `connectorScriptCallRequest` and `connectorScriptCallTarget`, the call into a first-party connector deployed as its own script, and reserve the `substrat-connector-` script name space for it.

## 0.202.0

### Minor Changes

- 7892b6b: A connection probe and a connection's activity can now say what its consent covers (`consent: { granted, missing, checkedAt }`). A non-empty `missing` means the connection needs a new consent round, not new keys.

  Fortnox reads the scopes each token mint names. A consent missing a scope the platform asks for shows as "needs re-consent", never as a refused credential. The probe reports it without refusing, and the sweep fails only the bindings that need the missing scopes, with a readable reason and no 403. `completeFortnoxConsent` returns `grantedScopes`, and its `financialYears` is `null` when the consent has no `bookkeeping` scope.

  The dashboard's connection view shows **Needs re-consent** with the missing scopes and a **Re-consent** button that starts the usual consent round. The consent callback names a shortfall, and passes it back to a vertical as `missing`.

- ef4631e: Mail-in addresses have abuse limits: `MAIL_IN_MAX_MESSAGES_PER_HOUR` (60) and `MAIL_IN_MAX_BYTES_PER_DAY` (250 MiB) per address, refused at SMTP time past either.
- d8530ae: An app's mail-in address in the dashboard: Settings → Integrations shows it with its counts, and a team owner or admin can get, replace or turn it off and set who may send. The control-plane API gains `GET`/`POST /tenants/:t/scopes/:s/mail-in` over a host-injected `mailIn` door, and contracts gain `mailInAddressAct` and `mailInStanding`.
- 44ce6fd: A managed tenant's sign-in client is registered once at its manager's auth server, keyed by its scope, so a retried `provision-tenant` reuses it. Deleting the tenant takes it off that auth server's account pages, and reaping it removes its client there too (#3261).
- b59a4af: Code reviews are shown priced at zero beside what they would cost. The model-usage summary takes the scopes whose lines are zero-rated, and each row and the totals carry `zeroRatedCalls` and `zeroRatedUsd`, left out of `billedUsd`. A team's usage gains a `reviews` block (tokens, would-be cost, charged), which the dashboard's Billing page shows as "free in preview". The console's model-usage table shows the zero-rated amount.
- f642a08: An Auth Server install can ask the platform to register it for platform-provided social sign-in itself (#1544). Opening its Connections page asks when it holds no relay client or lacks a provider the relay serves, at most once an hour, and a "Set up platform sign-in" button asks on demand and shows what the platform answered. The platform reconciles only the calling install's own scope, and never rotates the secret of an install that says it already holds a client.

## 0.201.0

### Minor Changes

- 1f564fe: A `provision-tenant` request may name one of the manager's own team auth servers in `instance.signIn.issuer`. The platform then registers the new tenant's sign-in client there, delivers it as the tenant's `substrat:auth`, and lists the tenant on that auth server's account page for its members (#3202).
- e210618: Code reviews have a per-workspace daily spend limit. A review is refused before its model call once the workspace's reviews would cost more today than the limit, and an upload is answered `429` with `reason: review_spend_limit_reached`. Staff set the limit per workspace as the `review` entitlement's quota, in cents. The `rate_limited` problem document may now carry a `reason`.

## 0.200.0

### Minor Changes

- 5f0276e: Commerce sources can report a product or order that left the store: `commerceChange` now carries `change: 'removed'` with `removal: 'trashed' | 'deleted'` and `observedAt`, keyed by the same `productId` or `orderId` as its upserts. Code that narrows a `CommerceChange` on `record` alone now narrows on `change` too.
- d08db0d: A commerce variant can carry its `stock`: whether the store counts it (`manageStock`), the `quantity` (`null` when it does not, never `0`), a `status` of `in_stock`, `out_of_stock` or `on_backorder`, the store's own word, and `sharedWithProduct` when one count covers every variant. Optional, so existing producers and consumers are unaffected.
- f648aa8: One WooCommerce product or order that cannot land no longer stops everything after it. A row the connector cannot read faithfully (a decimal-comma price, a stock count that is not a number) is skipped at once; any other failure on one record holds only its own walk, for three passes, before it is skipped too, and orders keep landing meanwhile. Skipped records are kept with their error, tried again hourly, and cleared when they land. The connection's activity reads "stalled at product 123" or "synced — 2 skipped", with each record's error. `listBindings({ …, health: true })` in `@substrat-run/vertical-host` answers each binding's health — the records it waits at and the ones it skipped — and lists the tenant's connections bound to the scope too, marked `owner: 'tenant'`. The `connectionBindingHealth` schema is in `@substrat-run/contracts`, and `ConnectionScopeBinding` in `@substrat-run/control-plane-client` may carry it.

### Patch Changes

- 53679f8: A store driver's canary fixture may hold up to 300 rows (`STORE_CANARY_FIXTURE_MAX_ROWS`, was 200), so it can carry a real graph repository: 240 foundation rows and a first write. The canary moves a fixture a row a page each way, so 300 rows is the 300-page store move one request is allowed (D-69).

## 0.199.0

### Minor Changes

- cdd061a: A `provision-tenant` request can name the requester's verified address as `instance.ownerEmail`. The new scope's owner seat then opens no first-sign-in window, and only a sign-in whose issuer verified that address claims it. A claim link still works.

  A vertical's `onProvision` hook must pass `ownerEmail` on to `setPendingOwner` and return what it answers. The provision route refuses (501) a request naming an address that the hook did not report reserved, and the platform fails such a `provision-tenant` request without activating the scope, so a vertical that cannot reserve the seat never leaves the window open on a tenant reported as created. Deleting a scope deletes the address its seat was reserved for, and a claim clears it.

  `GET /api/me` (`mountSession`) adds `ownerAddressReserved: true` to its `needs-setup` answer while the seat is reserved for an address, so an app offers a sign-in there instead of sending the owner for a claim link; the address is never in the answer. A worker that resolves its own callers uses vertical-auth's new `resolveSignedIn`, which claims a reserved seat for the verified address after `resolvePrincipal` finds nobody.

- 1227128: Your app can take payments through your own Stripe account. Connect Stripe from the dashboard with a restricted key; Test connection names the account and says whether it is live or test mode. A connection stays on that account and mode: a new key for the same one replaces the old, and a key for another account, or a live key replacing a test one, is refused and is connected as a new connection. Your app's worker calls `requestCheckout()` from `@substrat-run/vertical-host` to open a hosted checkout and sends the buyer to Stripe's page. The outcome lands back through the operation your app declares, as a `paymentChange`, a new provider-neutral payment shape in `@substrat-run/contracts`. Stripe's webhook only prompts the platform to read the outcome back from Stripe, and a regular pass catches anything a webhook missed. One reference is never charged twice, and a preview never charges anyone.

## 0.198.0

### Minor Changes

- e52951e: A builder can start a code review of a vertical its workspace owns once staff grant the workspace the `review` entitlement: `substrat review upload` names the vertical (`--slug`, default the project's) and prints the record with `--json`, and `substrat review <id>` and `list` read the workspace's reviews. A workspace has at most five reviews in progress and fifty in a 30-day window, and a review's model usage is metered to it. `review` joins `PLATFORM_ENTITLEMENT_KEYS`, so no vertical can declare it.
- a7d4147: A call made for a person through another app (`getScope(…, { delegation })`) now records which app acted: every event it emits and every denial it writes carry `delegation: { actor }`, in a new nullable `delegation` column on `_substrat_outbox` and `_substrat_denials` that existing scopes gain on their next wake (#3176). `readHistory`, `readScopeHistory` and the denial reads return it, with `null` meaning nobody acted for anyone; a consumer's or a schedule's emit never carries it. The event envelope carries it as an optional `delegation`, and the lake stream schema declares the column.
- f57381d: Delegation grants name their channels (`mcp`, or the new one-step `peer`), a peer call may carry a delegated token in `onBehalf`, and a module manifest may declare `delegations`: the apps that may act for a person in it, with which keys.
- 70d8dc5: Authentication diagnostics gain a `peer` stage: a call a master app makes for a person is recorded there, accepted or refused, apart from the ordinary bearer door. A master app's stored refresh tokens of expired sessions are now deleted, a bounded batch at each sign-in or token rotation; `sqlRefreshStore` takes `now`, `maxAgeMs` and `sweepBatch`.
- f57381d: A version's declared delegations travel in its permission registry: `substrat push` refuses a delegated key no module declares or one reserved to a system principal, the permission digest moves when a delegation changes (and stays put for a vertical that declares none), the promote diff lists each change by actor, keys and channels, and the control plane serves them on a version's flow.
- e52951e: `substrat changes` lists a vertical's open changes, whichever provider holds them: its GitHub pull requests, or a studio project's chat branches, each with its checks and its preview (`GET /verticals/:slug/changes`, for a builder and the dashboard's team credential alike). A repository that cannot be read answers why instead of failing, and checks the GitHub App may not read show as `unknown` with the reason.

## 0.197.1

### Patch Changes

- f3c4166: A seeded preview can be signed into inside the builder studio's preview pane (#3145). The pane's new "Sign in as…" menu lists the preview's people; choosing one has the control plane mint a one-time ticket for the signed-in person, which the frame redeems without rendering any page of the persona issuer. A deployment whose issuer is a persona issuer (`isPersonaIssuer`, a seeded preview and nothing else) now sets its sign-in cookies `SameSite=None; Secure; Partitioned`, so they survive the studio's cross-site frame; every other install keeps `Lax`/`Strict`. A seeded preview picks this up when it is pushed again on the released `vertical-auth`.

## 0.197.0

### Minor Changes

- 2fd76c2: contracts: download links, the read-side counterpart of upload links: the mint input, the path, and two kernel-authored events (`attachment.download-link-minted`, `attachment.download-link-revoked`).
  kernel: `ctx.attachments.mintDownloadUrl` and `revokeDownloadLink`; `ScopeHost.openDownloadLink` reads one file as the principal who minted the link, re-checking their read key on every read.
  adapter-sqlite: download links, in a new `_substrat_download_links` spine table that a copy leaves behind.
  adapter-cloudflare: download links, in a new `_substrat_download_links` spine table that a copy leaves behind.
  contract-tests: `downloadLinkContractSuite`, which both adapters run.
  vertical-host: `mountDownloadLinkRedeem` serves a download link's file, streamed and seekable, and `workerDoor({ attachments: true })` mounts it; the invocation log redacts its secret.
  control-plane-api: the platform entry re-emitted, so a pushed vertical's invocation log redacts a download link's secret.
  create-substrat: the template's comment names download links.

## 0.196.0

### Minor Changes

- 12933eb: An app can declare the issuer scopes its machine client needs, as `substrat.issuerScopes` in package.json (for example `["read:users", "users:provision"]`), and `substrat push` carries the declaration in the manifest. A sign-in scope or a malformed one is refused before upload. The team auth-server gains the two platform-gated routes that register, converge and remove one machine client per app, bounded by `MACHINE_SCOPES`. Nothing registers a client at install yet: the dashboard half follows.
- 8757b2c: A vertical can take its people from another app of the same tenant: the `identity.person@1` contract, the door that asks and keeps the answer (`@substrat-run/vertical-auth/people`), and `devPeople` for a dev server.
- 77ce7f0: A WooCommerce store can be connected from the dashboard with its URL and a Read REST API key. Its products and orders land in your app every quarter of an hour, through the operation the app declares, as `commerceChange` records: a provider-neutral commerce shape in `@substrat-run/contracts`, so another store platform's connector can feed the same operation. Test connection tells a wrong address from a wrong key and names the store. Read-only; stock, deletes and write-back are not in this release.

## 0.195.0

### Minor Changes

- 7ce7202: A clean-room preview created with `seed: true` holds the version's sample world, and anyone on the team signs in to it by picking a persona at the control plane's persona issuer (#3108). The builder studio's Run asks for one. A version that declares no world gets an `unseeded` preview, which `preview create` marks.

## 0.194.0

### Minor Changes

- 0dab770: A deployed vertical can hold its sample world in a seeded preview (#3108). `workerDoor({ world })` serves `/internal/seed-world` and `/internal/personas`, which seat the world's personas only in a clean-room preview; `seatWorldWith` and `personaPrincipal` seat them through the vertical's own identity directory, as the same principal on every push. A persona marked `invited` is offered but never seated. The template's sample world moves to `src/world.ts`.

## 0.193.0

### Minor Changes

- 0ed73dd: - contracts: the assistant stream's `source` event takes an optional `kind` (an open string, so a new kind never makes an older reader drop the citation) and `detail` (a short line saying where the source lives).
  - elements: `<sub-assistant>` draws an icon for a source whose `kind` is in `ASSISTANT_SOURCE_KINDS` and its `detail` quietly after the title, with new parts `source-icon` and `source-detail`; `AssistantCitation` carries both.

### Patch Changes

- 15e97c6: The router kick drains the scope a platform intent went into, not only the routed one: `onPlatformRequests` reports the scope, `kickFlags` writes it into `x-substrat-platform-request`, and the control plane honours it within the routed scope's tenant and vertical. A vertical-defined connector's binding can be polled on request (`verticalConnectorScopeSync`), so its connect-time sync and "sync now" run instead of answering 501.

## 0.192.0

## 0.191.0

## 0.190.2

### Patch Changes

- e2a6b1f: A mail-in delivery claims its message, so a sweep overlapping the first attempt stores nothing twice, a run that outlasted its claim writes nothing over the next one, and a killed run still counts as an attempt. The original message always uploads by the streamed route. `mailInChange` has had a `raw` kind since it was added: a handler that reads `change.index` after ruling out only `message` must now name `attachment`.

## 0.190.1

### Patch Changes

- c9db03c: A mail-in operation answering with a non-boolean `raw` of its own keeps its entity instead of losing the landing.
- f0dd3fe: A mail-in answer whose `raw` field is not a boolean keeps its entity, and reads as not asking for the original.
- 3c0c8e8: A mail-in answer whose `raw` is not a boolean keeps its `entity`, and `raw` is read as not asked for.

## 0.190.0

### Minor Changes

- de51bee: A mail-in landing can keep the original message: answer the `message` change with `{ entity, raw: true }` and the message's bytes are stored on that entity as `message.eml` (`message/rfc822`), followed by a new `raw` change on `mailInChange` before any `attachment` change. At least once, keyed by `messageId`. An answer without `raw` delivers as before.

## 0.189.0

### Minor Changes

- 4e3086b: A CSV export a spreadsheet opens as data, never as a formula.

  - `csvTable(header, rows)` and `csvCell(value)` from `@substrat-run/contracts`. A cell starting with `=`, `+`, `-`, `@`, a tab, CR or LF gets a leading `'`, then RFC 4180 quoting; a decimal string such as `-12.50` and a number are written as they are, and `null` is an empty cell.
  - `boundary-lint` rule **R13** refuses CSV cells joined by hand with `','` in module code, and names `csvTable`. A join that is not a CSV row opts out in a `boundary-lint-allow R13` … `boundary-lint-end R13` block.
  - The scaffold's `AGENTS.md` gains rule 12: a CSV is written by `csvTable`.

- 1da4079: **Breaking:** `defineOperations` refuses, at module load, an operation whose `permission` is `{ entity, idFrom }` and whose input takes a second field spelling the same id: a field equal to `idFrom`, or to `<entity>Id`, when case, `_` and `-` are ignored (`deal_id` beside `dealId`). The check reads `idFrom`, so a derived page filtering by the other field served any record the caller named. A vertical that declares such an input stops loading after upgrading; take the id once, in the field the path names. A bare `id` beside another `idFrom` is not refused.

### Patch Changes

- 3632ef6: A derived list narrowed to a parent pages only that parent's rows. `defineOperations` refuses a second input field over the parent's link column (`deal_id` beside the checked `dealId`), which let a caller pass the check on one parent and page another's rows, and the derived handler pins the link column to the checked id even for a plan built before that refusal.

## 0.188.0

### Minor Changes

- da48705: Deleting a scope now fences its stores. A deletion path sends `substrat.fence`, which the store entry answers in front of any driver: it marks the object, waits for the calls inside it, and hands the driver its `substrat.wipe`. The object then answers 410 `store_fenced` to a vertical's call, whenever it was signed, and refuses the platform's stage and commit, so nothing can recreate a deleted store. The retention sweep takes its copy-move claim before it fences, so a refused reap leaves the stores whole. A vertical reads a fenced store as `not_found`, with `storeCode: store_fenced`. Where a scope's row stays, the directory records the fence first (`markScopeStoresFenced`), and the scope then cannot be unarchived, restored into, backed up, forked or pulled whole, nor its tenant un-deleted. A reap asked again on such a scope takes no new backup. The platform sweep takes `reapTenantScopeFn`, the per-scope reap a tenant reap composes. The control plane uploads store scripts from its own bundled entry, so it deploys first and its walk replaces them; until the walk reaches a script a reap gets 502 and fails closed, after a snapshot or preview reap has unbound its names. No driver release is approved in production yet.

## 0.187.0

### Minor Changes

- c31c3d6: An operation reads the caller's verified address as `ctx.verifiedEmail` (K-61), passed to `getScope` by the door. A `join` or `sign-up` that takes `email` no longer loads: upgrading such a vertical means reading `ctx.verifiedEmail` instead.

## 0.186.0

### Minor Changes

- 589ae99: The graph store driver serves one vertical, the platform's own `modeling-studio` (D-67's narrow first use). Every other vertical that declares `graph` is still refused at deploy.
- 6a3b322: contracts: `codeForRefusalStatus` (the code a status-only refusal carries, never moving its status) and `problemCodeOf` (the taxonomy code a parsed refusal body declared).
  control-plane-api: `ConnectionRelayError` and `ConnectUrlRelayError` carry the `code` their status does, and their refusals answer with it.
  vertical-host: the connection, connect-url, connect-link and mail-in errors expose the platform refusal's code as `problemCode`, and read its sentence with `problemDetail`.

### Patch Changes

- 179b4ae: `substrat push` and `substrat preview create` refuse a source with no `pnpm-lock.yaml` before uploading, and the generated deploy workflow installs with pnpm alone, because the platform's build does.
- aba7e34: contracts and control-plane-api: the relay refusal codes' doc comments say which statuses carry none, and why a 403 is `forbidden`.

## 0.185.0

### Minor Changes

- cffd8d7: Meter how long each successful hosted build worked, per tenant and vertical, and report it in a team's metered usage.
- 7c04a4e: Each builder turn now records what is needed to compare it with another: the model that actually ran, a digest of its skills, the toolchain, cached tokens, steps, passes, generator and gate time, files written, and every tool's calls, failures and time. Generators emit a `tool-result` event, and a long gate output keeps its head and tail in the record instead of being lost.

## 0.184.0

### Minor Changes

- f1bd46f: Keep what stopped a platform build: an interrupted build's runtime error goes on a staff-only failure row, and staff can read a build's record by id.

## 0.183.0

### Patch Changes

- aa567d3: A hosted vertical's model usage reaches the ledger: the drain now files each line under the scope's own vertical instead of refusing it because the host labelled it with its package name.

## 0.182.0

### Minor Changes

- ab2cbdd: Add `substrat:redirects:<app scope>`, the delivery that keeps an app's OIDC client at a team auth-server in step with the hostnames the app answers on, and `oidcPostLogoutUrls` / `clientRedirectUris` to derive its URIs.

## 0.181.0

### Minor Changes

- 4808495: `PLATFORM_STORE_CODE` adds `substrat.scope_mismatch`, `substrat.undeclared_binding`, `substrat.reserved_operation` and `substrat.too_large`: a scope-store call the platform refuses now carries the refusing rule's code as `storeCode`. Code that compared `storeCode === 'substrat.refused'` for another scope, an undeclared binding, a reserved operation or a call body over the limit now sees that rule's code instead; `substrat.refused` remains for a platform refusal with no rule of its own. Read an unknown `substrat.` code as `substrat.refused` on a 4xx and `substrat.unavailable` on a 5xx.

## 0.180.0

### Minor Changes

- fd7be61: A member who is already in a scope can now be bound to a record by a `bind` link (K-60), a third capability mode beside `act` and `become`. A holder of the binding's key on the record mints it for one named member with the hosts' new `mintBindLinkBounded`. It binds that member when their own session presents it: `exchangeCapability(…, { mode: 'bind', presenter })`. It is single use, its expiry is optional, and it is on the spine as the new `capability.bind-minted` and the record's unchanged `entity.holder-bound`. An unbind of the record, or the erasure of the member it names, revokes it. `vertical-auth` mounts it with `mountBindLinkRoutes`, and `contract-tests` adds `bindLinkContractSuite`.

## 0.179.0

### Minor Changes

- f45974b: The access log names the person a read was made for (`onBehalfOf`) when a team credential carried one; rows written before the column read it as null.
- 1784e1c: Requests can be counted and filtered by the process state they moved an entity to. The invocation line carries `processStates` (each lifecycle move as `<entityType>:<state>`, never an id), the invocation record header and the router's request datapoint (`ROUTER_REQUEST_POINT.processStates`, blob 12) carry it too, and the tenant request reads take a `state` facet. A request that made several moves is counted under each one.

### Patch Changes

- 994a35f: A scope store object admits each signed envelope once: the store entry spends its nonce and refuses the same envelope again (K-59).

## 0.178.0

### Minor Changes

- 5c62ade: The scheduled directory backup reads and stores the directory a page at a time, so a directory larger than its Durable Object's memory is backed up again, and a failed copy is retried after six hours rather than on every sweep. Contracts adds `directoryDumpPage`; `HostAdmin` gains an optional `exportDirectoryPage`; `DirectoryBackupStore` replaces `put` with `begin` (a breaking change for a store implemented outside this repo) and notes attempts. Copies stored whole before this still read.
- 578b967: A team's own credential can read its lake events (`GET /tenants/:tenantId/lake/events`), with a required `since` and a window of at most 31 days ending at `until` or now, whichever is earlier; contracts adds `teamLakeEventsInput` and `LAKE_TEAM_WINDOW_DAYS`.
- 251a62b: A store call body is bounded by `STORE_CALL_MAX_BYTES` (4 MiB) in the verifier both store entries share. A larger one is refused with 413 before it is read when its `Content-Length` says so, and at the limit when it does not, so a body with no `Content-Length` is no longer refused with 411. The Python entry keeps the body in JavaScript instead of copying it to Python. The router and the control plane refuse to sign a call over the limit.
- 6984d2a: A store driver answers the reserved `substrat.selfcheck` with the catalog its built runtime serves, and a release carries a canary fixture at `driver_<package>/substrat_canary.json`. The rollout canary imports that fixture, expects it exported back unchanged, and refuses a release whose runtime does not build over it or serves another catalog than its approval records. `scopeStoreRunnerContractSuite` takes the driver's whole `catalog` and holds `substrat.selfcheck` to it. `substrat store-driver upload` counts the fixture's package as the control plane does.
- 251a62b: A store driver's dump moves in pages (D-69). The reserved operations `substrat.export` and `substrat.import` are removed, and `substrat.export-page`, `substrat.stage-page`, `substrat.commit-stage` and `substrat.discard-stage` take their place. A chain of pages is one moment, told by an opaque `revision`, and the commit is the only step that changes the object. A registration declares `dumpPageMaxBytes`, the largest page its driver takes, at most `STORE_DUMP_PAGE_MAX_BYTES` (3 MiB); one served by a plane that predates it parses, and `servedStoreDriverRegistration` reads a plane's registry dropping keys it does not know. The canary loads the release's fixture (`storeCanaryFixture`, a store dump of at most `STORE_CANARY_FIXTURE_MAX_ROWS` rows) as a stage of several pages through `writeStoreDumpPages` and reads it back through `readStoreDump`. The kernel exports `readStoreDump`, `writeStoreDump`, `writeStoreDumpPages` and `storeDumpPages`; the canary and the runner suite check the new operations, and `counterScopeStoreRunner` is a paged driver.
- 251a62b: `StoreError` takes an optional platform-written detail that rides in its message whatever the status, so a driver that breaks the page contract (a chain that repeats a cursor, a commit that miscounts its tables) says why. A read now refuses a chain that returns to any cursor it already asked with, not only the last one.

## 0.177.0

### Minor Changes

- 8ccf734: contracts: `builderTurn` and its page and detail schemas, the summary of one builder-studio turn (outcome, red gates, repairs, tokens, its range in the conversation record).
  control-plane-api: staff-only `GET /builder-turns` and `GET /builder-turns/:turnId`, relayed from the builder studio, with `listBuilderTurns`/`getBuilderTurn` on the staff client.
- 1b2892a: The control plane can read the migrations a pushed bundle registers (#2351): a `defineScopeDO` class exposes them under `REGISTERED_MIGRATIONS`, `loaderMigrationExtractor` evaluates a bundle in a Worker Loader isolate with no bindings and no network, and with the `extractMigrations` option a push whose declared migrations differ, or whose worker entry cannot be evaluated, is refused before upload. A version pushed earlier is read at its first promote. Both directories record the digest of what was read (`versionMigrationsExtracted`), and the promote review says whether its migrations were read from the bundle.
- e3f681a: A deployment can ask for an immediate poll of its scope's bindings of one provider (`/internal/connections/sync`, `syncConnections` in vertical-host) and reads what each poll did; Fortnox answers it through `pollFortnoxScope`, and `sweepFortnoxLedger` takes an optional `scopeId`.
- 90ca456: A store driver registration may name the verticals it serves and mark its erasure pending. The graph driver serves none yet, and a subject erasure that would reach a graph store refuses (501) and keeps the key. `substrat push` refuses a vertical the driver does not serve.
- 90ca456: The `graph` store driver is registered in `STORE_DRIVERS`, on D-67, which is admitted in `STORE_DRIVER_ADMITTED_ISOLATION_LIFTS`. A push that declares `driver: 'graph'` now passes `substrat push`'s check and the control plane's. No release of the driver is approved yet, so a hosted push, serve or raw version publish (`POST /verticals/:slug/versions`) that declares it is refused before anything is uploaded or published; the raw publish now puts a version's store scripts in place first, as a push does. With a driver registered, backup, wipe and erasure refuse (503) a scope whose running version cannot be told where a version of its vertical declared a store. Once a graph store holds data, never roll the control plane back below this release: an older one skips stores in backup, wipe and erasure.
- fafa51e: The event drain now prunes a scope's outbox: a row drained to the lake more than 90 days ago is deleted once every local consumer of its type has taken it, unless its type is exported to another vertical or it is its entity's newest event. History reads cover that window and older history is in the lake; a scope walk resumed below the pruned range refuses with `WatermarkPruned`, so a mirror resyncs. A consumer added later backfills only the retained window. Scopes that never drain are never pruned.
- 0afb860: A scope-store `storeCode` starting with `substrat.` is now the platform's alone: a call the platform refuses arrives as `substrat.refused`, one it cannot serve as `substrat.unavailable`, and an answer outside the envelope as `substrat.bad_envelope` (was `bad_envelope`). A store that answers a `substrat.` code itself arrives as `substrat.bad_envelope`, so a store's answer is never mistaken for the platform's. The contracts package adds `PLATFORM_STORE_CODE` and `isPlatformStoreCode`, and the kernel's `callScopeStore` takes `{ send, through: 'platform' }` for a transport whose answer comes back through the platform's hop.
- 90ca456: A store-driver release counts only code toward its 1000-module limit (D-68): a file Python can import or load (`.py`, `.pyc`, `.so`, also a versioned `.so.1.2`), by the new `isPythonCodeModule`. A data file beside it, such as a time zone file, counts toward the 10 MiB byte limit and the new 4000-file limit (`STORE_RELEASE_MAX_FILES`) only, and the module rule still judges its name. `substrat store-driver upload` counts the same way when it walks the release, and stops at the byte limit as soon as it is passed.
- 90ca456: `clientSafeStoreError` cuts a scope store's error answer to what a client may read, the rule `StoreError` applies. The router now hands a store's own refusal on to the vertical in its envelope, so its `code` arrives as `storeCode` on the platform path too.
- de5ea61: `storeAnswerOf` judges a scope store's HTTP answer once: an error envelope at any status, a result only on a 2xx. The direct-binding store path now refuses a result on a non-2xx as `bad_envelope`, as the platform hop already did.

### Patch Changes

- 3c97959: `defineOperations` refuses once with every problem its checks find, numbered, instead of stopping at the first; the paged-list and `authored` remedies now say which page is derived (`paged.over` with `derive: 'list'`) and that a `paged.sortKey` page needs no `authored`.

## 0.176.0

### Minor Changes

- 74b0e7a: The assistant stream gains a `host-event`: something the host did in a turn that is neither text nor a tool call, as a `kind`, a line of text and optional bounded `data`.
- 1e8abe0: Fortnox invoice bindings land each invoice's file on the entity the landing names, carry the balance, comment log and the rest of what a reader needs, and can read further back on their first pass with `options.firstPass`.
- 3630807: Fortnox invoice bindings can write decisions back with `options.writeback`: the sweep asks the vertical what is waiting, keeps undecided invoices from being paid, books the approved ones and adds to the comment log.
- e1ce6d8: A Fortnox ledger binding can land the year's whole SIE4 file with `options.form: 'sie'`, and keep older financial years with `options.years`.
- ab8f9c2: An operation may declare `impersonation: 'refused'`: an act only the person may make, which both hosts refuse under any impersonation session before its handler runs.
- be155c1: Unbinding a record now revokes its pending binding links in the same transaction, and the unbind answers `revokedLinks`: a link must not outlive the binding it was made for.

### Patch Changes

- 8d5d1a2: A scope dump carries each module table's own indexes and guard triggers, and a restore puts them back, so a module's own invariants come back with a restore; the restore's admin row says what was carried and which triggers were left out.

## 0.175.0

### Minor Changes

- 37e3153: The OpenAPI builder documents an operation marked `anonymous` with `security: []`, for a route called before sign-in.
- ac9be30: A request's invocation line names the lifecycle moves its operation made (`transitions`: entity, from, to). `assertTransition` takes the operation's context as an optional last argument and notes each legal move on it through the new `ctx.noteTransition`. Both scope hosts report the moves after the commit on `onEmitted`, and drop the ones a rolled-back `ctx.atomic` made. The tenant request read projects them. The work order and booking engines pass their context, so their moves are recorded.

## 0.174.0

### Minor Changes

- b8b837b: A declared route may answer more than one success status. It lists them in `statuses` (for example `[200, 202]`), a plain return answers the first, and a handler picks another by returning `answered(status, body)`. `mountRoutes` refuses a status the route does not list, and the OpenAPI document lists each status.

## 0.173.0

## 0.172.0

### Minor Changes

- e8e51ba: Requests can be counted and filtered by entity type. The invocation line carries `entityTypes` (the sorted distinct entity types its events were about), the invocation record header and the router's request datapoint (`ROUTER_REQUEST_POINT.entityTypes`, blob 10) carry it too, and the tenant request reads take an `entity` facet. A request touching several types is counted under each one.
- 279c6f3: Requests can be counted and filtered by the route that answered them, including requests that reached no operation. The invocation line carries `route` (the method and the registered route pattern, never the called path), the invocation record header and the router's request datapoint (`ROUTER_REQUEST_POINT.route`, blob 11) carry it too, and the tenant request reads take a `path` facet.

### Patch Changes

- 06c306f: control-plane-api: a scope copy of a busy source catches up on the writes it took while it was read, instead of waiting for a quiet moment
  contracts: a dump page says when it was read under the capture it was asked for (`captured`), and the capture's refusals are named (`CAPTURE_REFUSALS`)
  adapter-cloudflare: a dump page read under a capture says so

## 0.171.0

### Minor Changes

- 2c7b3a7: `buildOpenApiDocument` documents an operation's declared success status (`status: 201`) and its named response headers (`responseHeaders`), takes an optional `security` block (the vertical's session-or-bearer default otherwise), and moves a recursive schema's definitions into `components.schemas` so its `$ref`s resolve.
- e3f11a8: A paged scope copy can now catch up on the writes its source takes while it is read, so a later release can copy a busy scope without needing a quiet moment. A dump page read with `capture` opens a capture on the source and names each row by its source rowid (`rowids`). `exportDumpChanges` (`/internal/export-changes`, `exportScopeChanges`) hands over what was written since, in batches, and the final batch ends the capture at the write revision the copy is true at. `stageDumpChanges` (`/internal/stage-changes`, `stageScopeChanges`) applies a batch to the destination's stage, and `endDumpCapture` (`/internal/capture/end`, `endScopeCapture`) ends a capture whose copy stopped. A capture nobody asks for within one copy lease ends before the next write. Nothing calls these yet, and copies behave as before.

## 0.170.0

### Minor Changes

- f0e000d: A declared route (`defineRoutes`) can name `responseHeaders`. Its generated client method then answers `{ body, headers }`, and `headers` holds only the headers it names. A GET route's input field declared as an array is read by `mountRoutes` from every repeat of its query key, with each value coerced like the array's element. The generated client sends such a field once per value. A client whose routes declare neither gets the same output as before. Every generated client now answers a failed response whose body is not JSON (an HTML error page from a proxy, say) with an `ApiError` carrying its status, where it used to throw a `SyntaxError`.
- 0bc0f4a: Add `listBindings` and the `/internal/connections/bindings` relay: a scope reads its own connections bound to it, with the last successful sweep and the last failed one in the platform's words.

## 0.169.0

### Minor Changes

- 9e6412c: `HostAdmin.revokeFromConnection` takes one key back from a live connection on one scope, the inverse of a scope-level `grantToConnection`: the scope's grant tuple goes first, then the directory record is tombstoned so no reconcile delivers it again, and the action is audited only when something changed. Hosted, the tuple is removed through the new `/internal/connector-revoke` route of the deployment serving the scope; a deployment on an older `@substrat-run/vertical-host` cannot take it, and the call refuses with `ConnectorRevokeUnsupported` without changing anything. `ConnectionInspector.unbindScope` drops a connection's binding to one scope.
- 77d504f: A scope can make, bind and unbind its own connection through the connection relay. The upsert takes `owner: 'scope'` for a provider the scope's running version lands `on-request` and whose connector opens a scope's own connection. `relayConnectionBind` and `relayConnectionUnbind` (`/internal/connections/bind` and `/unbind`) bind that connection to that scope alone, with the scope's own options validated by the connector, and take the binding and its key back again. A vertical-defined connector's routed event is handed its scope's own connection when it holds one. The kernel exports `onRequestLandingFor` and `binderOf`, `ConnectionBinder` gains `unbind`, `revokeFromConnection` takes an optional `revokedBy`, and the binding audit an optional `requestedBy`.
- fb2de85: The connection store can hold a connection owned by one scope, keyed apart from the tenant's and every other scope's, so two scopes could each hold their own connection to one account. `Connection.ownerScopeId` names the owner (`null` for a tenant-owned connection), `createConnection` takes it, `listConnections` filters by it, and `openConnection` opens a scope's own connection only when its owner is named. The connector pass never lands a scope-owned connection. Tenant-owned connections behave exactly as before, and the connection relay still makes only tenant-owned ones.

## 0.168.0

### Minor Changes

- e34da92: A connection landing can declare `bind: 'on-request'`: the connector pass then grants and binds nothing for it, so a scope can bind its own connection with its own options. Leaving `bind` out keeps today's behaviour (`every-install`), and the permission digest of a vertical that declares no on-request landing does not move. `substrat push` now sends each module's landings with the deploy manifest, and the control plane refuses a push whose registry disagrees with them about a landing's mode.

## 0.167.1

## 0.167.0

### Minor Changes

- 280f175: - A connection binding declares the kind of data it lands, and a Fortnox binding is either a ledger or a supplier-invoice binding; one scope holds one kind, and the ledger sweep reports a supplier-invoice binding as unsupported instead of syncing it (#2706).
  - The automatic landing pass writes a Fortnox or Planima binding after it has validated the declaration, and grants the connection's permission right after (#2706).
  - A store driver registration carries its isolation basis, and every store-driver release reader takes the approved release instead of a compiled pin (#2707, #2713).
  - A mail-sending connection's verified senders are data: the control-plane API lists them (`GET …/connections/:id/senders`, and `mailSenders` on the connection's detail) and sends a test message through the connection (#2714).
  - `ControlPlaneBuilderClient.rollOutStoreDriver` documents that it rolls out an approved release (#2713).
  - The dev issuer answers a refused `/dev/token` request as `application/problem+json` (#2711).

## 0.166.0

### Minor Changes

- 9499b29: Build releases on the platform from tenant projects stored in GitHub or Cloudflare Artifacts. CLI push and preview submit source snapshots, and builder projects use the same repository and release pipeline with pinned source and toolchain provenance.

  This changes the deploy protocol: client-built module uploads and the builder's R2 Git bundles are no longer supported. Deploy the source builder and control plane together, then update the CLI. Existing builder projects are not migrated.

## 0.165.0

### Minor Changes

- 7df34ee: Allow application owners to publish a versioned Markdown description with `substrat.concept` in package.json. The CLI includes only the explicitly selected file, bounded to 64 KiB and confined to the application directory. The control plane exposes the published snapshot using the existing owner and listed-application visibility rules.

  The dashboard's Ask assistant can query the running application's description by section, with version checks, bounded pagination, and redaction before text is split into pages. Existing releases without a published description remain supported.

## 0.164.0

### Minor Changes

- 170078f: A vertical declares only entitlement keys inside its own namespace (#2388): its bare slug and the keys the platform publishes for engines; a tenant-provisioner manager (one declaring `provisions`) may also declare plan SKUs that are not another vertical's slug. A push declaring any other key is refused with a 422, and a platform-granted key (`dashboard`, `builder`) is declarable by none. The install and grant paths read a registry row through the same rule, so a vertical pushed earlier grants nothing foreign while its published versions keep loading. `@substrat-run/contracts` exports `bareSlug`, `declarableEntitlementKey`, `grantableEntitlements`, `entitlementNamespaceRefusal`, `ENGINE_ENTITLEMENT_KEYS` and `PLATFORM_ENTITLEMENT_KEYS`. `npm create substrat` now gates the scaffold on its project name, which is the slug it is pushed under, instead of a fixed `bikeshop`.

  The control plane must deploy before the dashboard: the dashboard's install reads the grantable keys from the control plane's install catalog and no longer filters a pushed vertical's declared set itself.

- 3225234: Inbound mail (#2611). A scope can have an address on the platform's receiving subdomain (`in.substrat.run`) that mail is forwarded to, and each message lands through the operation its vertical declares (`connections: [{ provider: 'mail-in', operation, permission }]`), with attachment bytes stored on the entity that operation answers. Each address is its own `mail-in` connection: granted the declared key on its one scope, rotatable (mail in flight moves to the new address) and revocable, and the actor of everything a delivery writes. Unknown or revoked addresses, messages over 25 MiB and senders off an address's allowlist are refused at SMTP time; an allowlisted sender must be proven by DMARC/DKIM for `From:` or SPF for the envelope, read from the receiving MX's own stamp only. Accepted mail is stored before the SMTP answer, deduplicated on `Message-ID`, delivered straight away and retried by the connector pass, and dead-lettered after eight attempts. contracts: `mailInChange`, `mailInMessageAnswer`, `mailInAddress`, the relay shapes and limits. vertical-host: `mailInAddress` asks for, reads, rotates or revokes the scope's address from the vertical's worker (a proven caller is required).
- 0b19237: Promoting a version whose permission or migration digest changed now requires the review binding alongside its acknowledgement. A client that sends a bare acknowledgement receives `precondition_failed` with an instruction to upgrade to CLI 0.45.0 or later and retry with the current review. The review gate is shared by both scope hosts; no CLI floor or version negotiation is added.
- 1e5a5af: Vertical-defined connectors (D-64, proposed). A vertical can define its own connector, named `<namespace>.<name>`, and ship it with `substrat push`. The platform keeps the credential, the bindings, the connector's state and the sweep schedule, and runs the provider code in the vertical's own worker through the router, so the vertical's declared `outbound` hosts bound it. vertical-host: `defineConnectors`, `declareConnectorEvents` and `runConnectorCall` under `@substrat-run/vertical-host/connectors`; `mountPlatformSurface({ connectors })` serves `/internal/connector-probe` and `/internal/connector-call`. kernel: `ConnectionContext`, `ScopedConnectionContext` and `ConnectorRefusal`, the capability a connector is handed instead of `HostAdmin`; the connector and landing passes take `sweeperFor` / `binderFor` fallbacks. contracts: `connectionProvider` accepts one dot; the declaration, call and binding schemas; `deployManifest.connectors`, `permissionRegistry.connectors` and `pushedConnectorProblems`; the wire gate admits the router on the two connector paths. control-plane-api: the vertical connector sweeper, binder, inspector and dispatch handler, and the push routes refuse a connector grant the registry does not declare or reserves. cli: `substrat.connectors` is read, validated and pushed, and a connector's standing grants join the permission registry and its digest. router: the `ConnectorCalls` entrypoint. control-plane: the `CONNECTOR_CALLS` binding and the fallbacks at every connector lookup. dashboard: an app offers the connectors its vertical declares.

## 0.163.0

### Minor Changes

- 2eedfee: Wire signing: the nonce store for signed calls pinned to a scope (RFC wire-signing §4, follow-on 5). A signed call that changes state and names its tenant and scope is accepted once; the same envelope sent again is refused as `replay`.

  - **kernel.** `WIRE_NONCE_DDL`: two spine tables in every scope's own storage, `_substrat_wire_nonces` (`nonce` primary key, `until_s` integer Unix seconds, indexed) and `_substrat_wire_nonce_count` (one row). `claimWireNonceIn` is the one claim both adapters make: in one transaction it purges up to `WIRE_NONCE_PURGE_BATCH` (64) rows whose window has passed, answers `false` for a claim after `until` or a nonce already held, `'full'` at `WIRE_NONCE_CAP` (180 000 live nonces), and `true` once it has recorded the nonce. `isWireNonceTable` and `isWireNonceWrite` mark the store as store-local. `WIRE_NONCE_FULL` is the cap's sentence.
  - **adapter-sqlite and adapter-cloudflare.** Both build the tables in `KERNEL_DDL` and expose `claimWireNonceLocal(tenantId, scopeId, nonce, until)`. The answer is `true` or `false`, and the store at its cap throws. On the hosted adapter the claim is a new ScopeDO method, `claimWireNonce`. It runs on the bookkeeping path, so it advances no write revision a carry fences on. On both adapters no dump carries the tables and no load takes them from one, so a load, restore, wipe or delete leaves the store empty, and a rewind leaves it as it was at the bookmark. There is no provisioned check: the call that provisions a scope spends its nonce there too.
  - **control-plane-api.** The platform's entry fills the verifier's nonce seam through the scope host the vertical registered with `mountPlatformSurface` (`platform-entry/nonce-store.ts`, `nonceStoreOf`). The seam now takes the tenant beside the scope. A bundle that registers no host, or a host from before the store, stays the `no-nonce-store` fault. A store that throws or is at its cap is the `nonce-store` fault, a 503 in every state. The readiness report adds a standing blocker on `signed-only` for the nonce store, which no record can show yet. The entry is re-emitted.
  - **contracts.** `WIRE_FAULTS` gains `unscoped`: a call that keeps nonces and names no scope, which no version's store can hold, is counted apart from a version with no store. The list only grows.
  - **contract-tests.** `wireNonceContractSuite`, run on both adapters.
  - **Version skew.** A version built before the store answers as it did: the `no-nonce-store` fault, handed on in `dual`. A call with no envelope never reaches the store. Under `signed-only`, a version without the store answers every scoped call that changes state with the fault, which is why the readiness report blocks on it.

## 0.162.0

### Minor Changes

- 7d71f13: The wire-signing readiness report (RFC wire-signing, follow-on 4). `POST /wire-auth/readiness` reads the fleet's capability records and the fleet walk's admin rows, and lists what still blocks three rollout steps: moving an environment to `signed-only`, dropping a public key (when the body names the key, its issuer and `since`, the moment the control plane's list stopped naming it), and withdrawing the shared credential. The report is advisory and read-only. It informs the person taking the step, and no tooling enforces it yet. It calls nothing and writes nothing; its record reads leave their access-log rows. It takes a staff sign-in, and it is paged like the walk: `limit` runs from 1 to 50, and a value outside that is refused.

  A script with no record, a held record and an unverified one are listed as unknown, and every gate blocks on them. A record is trusted as current only when it was written after the last applied confirming walk began. When that walk cannot be found whole in the admin log, confirmation is unknown and blocks the move to `signed-only` and every key drop. Everything that blocks `signed-only`, except that step's standing blockers, also blocks the credential withdrawal. A script that does not carry and verify signed calls still needs the shared credential, and that includes a script given no lists under a canary or with the rollout off. While the settings are refused, the report names only the refusal, not the rollout state it hides. Every page says its answer is as of each record's recorded time, not live (`asOf`): run the confirming pass immediately before any flip or drop, and run the report after it. Every reason is a fixed sentence that names at most a setting or a vertical, never a key, a key id or a tenant.

  `@substrat-run/contracts` adds `WIRE_UNSIGNED_ROUTES`, the routes a signer leaves unsigned by design (today `POST /internal/connector-attachment-stream`), each with its method, path and reason, and `wireUnsignedRouteOf`. The report lists each of these routes as a standing blocker of `signed-only`. The control plane's signer counts a streamed call to a listed route as `skipped`, as before. A streamed call to any other route is still sent as given, but is now counted `failed` with the reason `stream-unlisted`. `@substrat-run/kernel` adds the optional `startedAt` to the walk's `WireWalkAudit`, and every `walkWireAuth` row now records when its pass began.

## 0.161.0

### Minor Changes

- 7d34c2c: A platform intent's journal no longer carries text from beyond the scope that raised it (#2556, after #2554). The scope's vertical reads that journal (`lastError`). Three intents can fail with text that belongs to another deployment or another tenant: a peer call answered by the target vertical's deployment, and `provision-tenant` and `set-entitlements` once they act on the managed tenant and its deployment. For those, the journal now says what failed and at which step, under the platform's own reference, for example `the call to 'crm' (operation 'customer/list') did not complete at its deployment (reference <ulid>)`. The failure's text goes to a staff-only ops-failure row under the same reference. The journaled attribution keeps its origin and code, but no longer a permission key read from that text.

  - **A pass that leaves the intent pending** files staff's row once per intent and sentence (`stage` `transient`). The row opens with the sentence the scope was told (`platform intent <id> pending (<sentence>): <text>`), after the upstream marker. The marker is read from the failure's own text alone, because a sentence can quote the caller's input (a peer call's operation). Marker spellings in the opening are neutralised. A later pass whose sentence is the one its previous settle journaled reuses that reference for 24 hours, after one ledger read by the reference confirms the row, and files nothing. So a stuck intent reaches the staff digest once a day, not on every pass. A pass that fails at a different step journals a different sentence, so it files its own row under a new reference. If the ledger cannot be read, the pass files anew and leaves staff a `transient-lookup` note naming the reference it could not confirm.
  - **A terminal settle or the attempt ceiling** files the pair it already filed (#2554), and the journal names that pair's reference.
  - **Every other refusal** the platform writes about the scope's own tenant (an undeclared peer, a target that is not installed, a refused payload) is journaled as before. The one exception is `set-entitlements` finding no deployment for the managed scope. It now names the payload's own ids (`no deployment is bound for scope <id> of tenant <id>`), not the vertical that scope runs.

  The tenant slug refusal no longer names the tenant that holds the slug, on either adapter: `tenant slug '<slug>' is already taken (slugs are unique)`. Subject erasure reaches the new staff row as it reaches a pair. In the kernel, `withheldStaffFailure` builds that row. It takes an optional `opening`. In contracts, `withUpstreamReference(raw, opening?)` puts that opening after the marker, `neutralUpstreamMarkers` neutralises marker spellings, and `withoutUpstreamReference` reads a staff row's text past its marker.

- 8bb7be5: A role a release drops is kept as a tombstone, and the reserved-key rule reads a system-held one as the definition it was (#2531).

  - **adapter-cloudflare: `applyProjection` tombstones instead of deleting.** A CP-less provision, reconcile or restore repair that leaves a tenant's role out of its set now marks that role's row revoked (`revoked_at`, the column the table already has), keeping its keys and holder, rather than deleting it. A row already tombstoned keeps its first `revoked_at`, and a role the set names again is written live, which clears it. Tombstones are kept for good, as evidence (K-21). **Authorization is unchanged:** every reader that expands a role (the local checker's `getRole`, the lockout repair's effective-grant query, `roleStateHere`'s `roles`) skips a revoked row, so a seat in a dropped role grants nothing, exactly as when the row was deleted, and grants again once the role is added back. No migration, no new table or column; what changes is that dropped rows stay in the scope, and in its dumps.
  - **The rule (kernel).** `StoredRoles` gains an optional `dropped`, and `reservedRoleSetRefusal` judges a key with no live row against its tombstone when that tombstone is **system-held**: a re-add as system-held is not refused for a seat in it, and a re-add as a person's role counts its keys as reserved. A person's tombstone, or one with no holder, counts as no definition stored, as before. This is parity with keeping the role defined across releases, not proof the seat is a host principal's. `dumpRoleState` returns a dump's tombstones as `dropped`, so a restore's pre-check sees them too.
  - **The wire.** `RoleState` (the vertical's `GET /internal/role-state`, adapter-cloudflare's `roleStateLocal`) gains an optional `dropped`, and control-plane-api's `VerticalClient.roleState` reads it, so a promote judges with the tombstones its reconcile will. A deployment that predates tombstones sends none, and a control plane that predates them strips the field; either way the promote is as strict as before. adapter-sqlite has no release projection, drops no role and sends none.
  - **Scope health counts the roles in force.** contracts' `ScopeTable` gains an optional `liveRowCount`: for any table with a `revoked_at` column, a vertical's own included, the number of its rows whose `revoked_at` is null, a count by that column and nothing more. For the platform's tables that tombstone (`_substrat_roles`, the tuple tables) that is what is in force; for a vertical's table it is whatever the column means there. Both adapters' table listings answer it. control-plane-api's `GET /tenants/:tenantId/scopes/:scopeId/health` reads `roleCount` from it, so a projection holding only tombstones still reports `roleProjectionEmpty` (#321); the console and `substrat scope health` show the same count. A deployment from before #2531 answers no `liveRowCount` and kept no tombstones, so its `rowCount` is that count. The Data view keeps paging every row, tombstones included.

- 81a07aa: The fleet walk (RFC wire-signing, follow-on 4) is refused while the control plane's settings are. When `WIRE_KEYS_ROLLOUT` does not parse, or a public key list does not load, every pass of `POST /wire-auth/walk` answers 409 before it walks anything, dry or applied. Its `walkWireAuth` row carries the new `refused` field (the setting and the problem, never a key). Refused settings give every script nothing, and an applied pass would otherwise have written that as a fleet-wide withdrawal. A script never acts on refused settings during a pass either.

  A hold keeps the first `WALK_HOLD_BINDINGS_MAX` (64) binding names that differed and counts the rest in the new `walkHold.more`. A hold write that fails is tried once more; when it still fails, the script's failure says the hold could not be written. A pass's cursor now takes any version id after the vertical (the publish route takes any id), so a pass that ends on such a version answers a cursor the next pass accepts. The serving script's position is `<slug>|`.

- 14ce171: The fleet walk (RFC wire-signing, follow-on 4): a key listed, rotated, dropped or withdrawn now reaches every deployed script, not only the ones an upload happens to reach. A version's own script, the one a preview is routed to, is uploaded once at its push, and until now nothing rewrote its key lists.

  `@substrat-run/control-plane-api` adds `POST /wire-auth/walk`. It brings each script the registry names (each vertical's serving script and every version's own script) to what the control plane's settings give now: both public key lists, the script's own name and `dual`, or none of them. It changes only those four settings, through the runtime's script-settings endpoint (`createWfpWireSettingsApi`, passed as the new `wireSettings` option), without uploading the script again. Every other binding goes back as it was read, and a secret is never read or sent. The walk is run by a person: it takes a staff sign-in, never a service token, and does a dry run unless the body says `apply: true`. Each pass walks at most `limit` scripts and answers the cursor the next one starts from. A script whose record already says it carries what is given is not read, so where the rollout was never set a pass makes no call to the runtime; a confirming pass (`confirm: true`) reads every recorded script instead, and ends every walk before a key is dropped. A script with no record is read back first: one that runs without the platform's entry is skipped (`no-entry`), never given lists or recorded as verifying. One script's failure is recorded as an operational failure (`wire-walk`) when the pass applies, and the pass goes on; a dry run files nothing and releases nothing, and a vertical deleted since it was listed is passed over. When the read after an update differs, or the served version moved under it, the script is held. Its record carries `walkHold`, naming the bindings that differed, never a value, and stating only what is so: the record as it stands when the hold is written, or for a script with no record a new `withheld: 'unverified'` that claims no lists. A script the walk wrote and could not confirm is never left without a hold. Later passes leave it alone until a person names it in `release` or an upload of it writes a fresh record. The walk is not to be run while a push or promote of the same vertical is in flight. `wireUploadGiven` and `wireEntryOf` split `wireUploadFor`, so a walked script and an uploaded one are given the same.

  `@substrat-run/contracts` adds the record's optional `walkHold`, the `unverified` reason (only beside a hold), and the `walkWireAuth` admin action. `@substrat-run/kernel` adds the optional `HostAdmin.recordWireWalk`, which writes one `walkWireAuth` row per pass, and its `WireWalkAudit` entry. A capability record is now written only for a vertical the registry holds: `recordWireAuth` refuses any other slug as `not_found`, in the same directory transaction as the write, so a later registrant of a slug never reads a record of an upload made before it held the slug. Every upload records after its vertical is registered, so this refuses only a write that raced the vertical's delete, and the uploader reports that as its operational failure. Both adapters implement it, and `@substrat-run/contract-tests` holds them to it, a directory restore included. The dashboard's admin log reads the new action as "walked wire auth".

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

- f0b5904: A stored attachment can always be read back through the connector attachment route (#2519). A filename with a character outside Latin-1 (an en dash, an accented capital, an emoji) or a content type a header refuses made the route throw, so a file both upload routes had accepted could not be read by a connector. The record header is now printable ASCII (non-ASCII characters are `\uXXXX` escapes in the same JSON, so a client that predates this change parses it unchanged), and the response's own `content-type` falls back to `application/octet-stream` when the stored type is not header-safe. The client reads the content type from the record, which carries the stored value exactly.

  **New refusals, at every door that stores an attachment.** An upload is now judged by one schema, `attachmentUploadFields` (with its bounds in `ATTACHMENT_FIELD_MAX`, both in `@substrat-run/contracts`), and refused before a byte is written when its filename is over 512 UTF-16 units, its content type over 255, its entity type over 128, its entity id over 255 or its creator over 128. The connector upload routes (multipart and streamed) answer 400 naming the field. These bounds keep the record a read-back carries under 8.2 KiB; a 400-character path still stores. `attachmentRecord` itself is not bounded, so a row stored before these bounds still parses and reads back.

  A record already stored with a string long enough to push the read-back header past 10 KiB is read back with every string brought to its bound: a filename, entity type, entity id or creator is cut and ends in `…`, and a content type over 255 is sent as `application/octet-stream`, both in the record and as the response's own `content-type`. A creator that is a JSON actor and is cut stops being parseable JSON: the `…` at its end marks it. The bytes, size, sha256, visibility and dates are exact, and a record that fits the header is sent as stored. Nothing stored is rewritten. A stored row that does not parse as an attachment record is now answered as a server error (500), not a 400. An upload link's entity is bounded the same way at the mint, so a link no redemption could use is refused to the minter.

- 763957c: The buffered connector upload is held to a size bound before it is buffered (#2538):

  - **A buffered bound.** `CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES` (16 MiB) is the most a buffered connector upload may carry. It is lower than the stream route's 95 MiB on purpose: that one is a request-size limit, this one a memory limit, since a buffered file is resident several times over at once. The 95 MiB bound stays for streamed uploads.
  - **The multipart route.** `POST /internal/connector-attachment` refuses a `Content-Length` over 16 MiB plus a 16 KiB multipart envelope (`CONNECTOR_ATTACHMENT_MULTIPART_ENVELOPE_BYTES`) with a `413` before it buffers anything. A body with no `Content-Length`, or one that understates it, is cut off at the same count while it is read, and a file part over 16 MiB is refused once parsed. Until now the route read a body of any size into the worker's memory.
  - **The client.** `VerticalClient.connectorUploadAttachment` refuses a buffer over 16 MiB with a `413` and sends nothing.
  - **The sentences.** Each `413` says to use the streaming upload above 16 MiB. The body-level refusals name the request body, not the attachment (`connectorAttachmentBodyRefusal`); the file part and the client use `connectorAttachmentBufferedRefusal`; the stream route's sentence is unchanged.
  - **Connectors.** `connectorUploadBody` (kernel) hands a connector's bytes to an upload as the buffer up to the bound and as a sized stream above it. The Microsoft 365 file sync (files up to 50 MiB) and the Scrive sealed PDF use it, so a file over 16 MiB keeps landing by the streamed route.

  Rollout: on a deployment that predates the streamed route (#2498), a 16–95 MiB upload has no working path until the vertical is re-pushed: the client refuses a buffer that large, and the stream route answers 501 "redeploy". Until then the Microsoft 365 sync holds such a file without its bytes, reports it (`skipped` on the sync result, naming the item, and in its held state), carries on with the rest of the pass, and tries the file again when the drive next presents it. Any other upload failure still stops the pass and retries the page, as before.

  A multipart upload over 16 MiB, which the route accepted until now, is refused. Use a streamed body for a file that large.

- 361136b: A confined caller (a tenant credential or a builder) no longer reads what an upstream, a store or a deployment answered when a failure reached installs that may not be its own (#2540). It sees only its own scopes and no upstream text; staff keep the text.

  - **The answers.** These say that the step failed and carry a `reference`:

    - a prod promote's failed in-place serve (`502`, whose `detail` is now the fixed sentence), its store backfill (`storeBackfill.error`) and an export-break listing that could not be read (`exportBreaksUnavailable`);
    - a refusal to judge whom a promote or bind breaks (`503`), on every route that reaches it, the promote and `GET …/promote-impact` among them. The kernel's sentence names the app it could not read and that read's error, so the API answers it itself (`isExportBreakUnjudged`, new in the kernel);
    - on `POST /tenants/:tenantId/scopes/:scopeId/provision`, which a builder may call on any install of its own vertical, `storeError`, and a failed reconcile's answer for another tenant's install. A builder repairing its own tenant's install still reads the vertical's own answer, and a reconcile refusal (4xx) of another tenant's install is answered with the sentence and logged without filing a failure, as the 5xx backstop leaves a 4xx unfiled.

    Staff are answered the text, with the reference beside it.

  - **Where the text goes.** To the `control-plane.unhandled` log line, with the request's method, path, vertical, version, tenant and scope, and to an ops-failure row with no tenant on it, so it never appears in a tenant's `GET /ops-failures`. Both carry the reference, which is always the platform's own. An upstream trace handle the text carries (`reference = <id>`, at most 64 characters) is kept only on the row with no tenant, at the start of its text, as `[upstream reference = <id>]`, so a bounded row keeps it. Any spelling of that marker in the text is neutralised first, and is never read as the handle, so only a genuine `reference = <id>` makes one. These are `withUpstreamReference`, `upstreamHandleIn`, `upstreamReferenceMarker` and `upstreamReferenceOf`, new in contracts. The same holds for every row the API files under a tenant, the backstop's included: its reference is the platform's own, and a handle in its text goes on a staff row beside it, under that reference. A row whose text the caller was answered in full still says what it said; staff, and no longer the tenant, find it by the upstream id. The one exception is a failed upload of a builder's own bundle (`deploy.upload`), which answers the builder the upload's text verbatim: its row keeps the upstream handle as its reference, so the builder still finds it by the handle the CLI printed (#559). Staff's `GET /ops-failures?reference=` finds both rows of the pair by either id (`OpsFailureFilter.referenceInText`, new in the kernel). `opsFailureReferenceWhere` is the one narrowing both adapters run, and it reads the marker only at the start of the text. A confined caller's search stays exact. The console's support-ticket copy offers Cloudflare's id when a row names one.
  - **Rows a tenant reads back.** An ops-failure row attributed to a tenant says what the request was answered, whoever made it, staff included. That is only as clean as the answer, which is why the answers above changed. When the failure's own text differs, the API writes one failure with a `detail` (`OpsFailureInput.detail`, new in the kernel). Both adapters write it as the tenant's row plus a row with no tenant carrying the text, under one reference, and count it once: the issue's sample is the text, owned as the platform's, as the row it copies is, so a subject erasure reaches it on an id match. This covers the 5xx backstop's row and the rows of every answer above. The staff failure digest lists such a pair once, as its text, under its tenant. The console's failure view links a tenant's row to every row with its reference.

- dc3b911: Meters 1 and 2, kept daily (#2501). `/meters` recomputes its reading on every call, so a past day's reading was gone. The platform sweep now keeps one row per (UTC day, tenant), taken by the first pass of the day: the tenant's status and whether it is billable, its scopes by effective status, the same counts split by vertical, and every grant (key, plan, expiry) with whether it was live at the snapshot's instant.

  - contracts: `meterDay`, `meterDayVertical`, `meterDayGrant`, `meterDayTake` (the record of a day, with `failingSince`/`failingCount` while a run of failures lasts) and `meterDaysReading`.
  - kernel: `METER_DAYS_DDL` and its statements, and the sweep's opt-in `meterSnapshot` phase. One directory transaction reads the tenants, their scopes and their grants, folds them with `foldMeterReading` and writes the day, so a kept day follows the same billable rule as `/meters`. A reaped tenant has no row. The first pass of the day takes it, and the later passes of the day do nothing. It runs after the scheduled work, just before the request rollup and the access-log drain, with a 30-second deadline. A failed attempt writes nothing and the next pass of the day tries again. A run of identical failures, across midnight too, reaches `report.errors` once, and the report's `streak` carries it on every pass until a snapshot is taken. Options that would misconfigure it are refused. Also four optional `HostAdmin` methods (`recordMeterDay`, `listMeterDays`, `listMeterDayTakes`, `pruneMeterDays`). The snapshots prune by the request rollup's horizon, `BILLING_ROLLUP_RETENTION_MONTHS`, still `null`, so nothing is pruned.
  - adapter-sqlite, adapter-cloudflare: the two directory tables, created on start, and the methods. contract-tests holds both adapters to them.
  - control-plane-api: the staff-only `GET /meters/days` (by default the 31 days ending today, narrowed with `tenantId`, with the record of each day) and `readMeterDays` on the staff client.
  - control-plane: the scheduled pass takes the day's snapshot, and its log line names the day taken and a failing run (error, start, attempts) on every pass it lasts.

  No existing retention changes.

- a283098: Add the provider-neutral file-source vocabulary to `@substrat-run/contracts` (#2499): `fileSourceChange` (the change a sync lands through a vertical's operation), `fileSourceWriteRequest` (the payload of the event a vertical emits to write files, with its explicit `conflict`), `fileSourceConflict`, `fileSourceUpsertAnswer` and the three caps `FILE_SOURCE_MAX_FILES_PER_WRITE`, `FILE_SOURCE_MAX_FILE_BYTES` and `FILE_SOURCE_MAX_WRITE_BYTES`. A vertical codes against these names and a second file-bearing provider lands on the same words. The Microsoft 365 connector now takes its schemas from contracts and exports them under its existing names (`microsoft365ChannelChange`, `microsoft365FilesRequested`, `MAX_FILES_PER_EVENT`, `MAX_FILE_BYTES`, `MAX_EVENT_BYTES`) as the same schema objects, so nothing about its behaviour, its event type or its payloads changes.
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

- ee05879: Connectors can now move a file into an attachment without holding it in memory (#2498): memory stays bounded whatever the file's size. A streamed body is bounded by an idle window rather than a total deadline (#2518): a transfer that keeps flowing can outlast `timeoutMs` if it finishes within `STREAM_MAX_DURATION_MS` (10 minutes), and one that stalls (30 s without a byte, or a source that makes no progress) errors the stream, and the upload lands no object and no row. Every byte seam on the way in also takes a `SizedByteStream`, which is a stream plus the length its producer declares:

  - `ConnectorResponse.body` is the provider's response as a stream. It is optional, like `headers`, so a hand-built stand-in keeps compiling. It carries the body decoded: for a response sent with a `Content-Encoding`, `Content-Length` counts the compressed bytes, so take the length from the provider's own record of the file.
  - `ConnectorRequestInit.body` accepts a sized stream. `globalFetch` sends it at its declared length: on workerd as a `FixedLengthStream`, on Node with a `Content-Length` header and `duplex: 'half'`. `fetchLikeOf` turns any runtime `fetch` (a bound global, a service binding, a stand-in) into a `FetchLike` that does the same; `globalFetch` is built from it, and both hosts and `runPlatformSweep` pass the `fetch` they are given through it, so a sized body never reaches a runtime `fetch` as `"[object Object]"`.
  - `AttachmentUploadInput.body` and `TenantBlobStore.put` accept a sized stream. The bytes reach the blob store as they are read. Their sha256 and size are taken on the way through, with workerd's `DigestStream` or Node's `createHash`. The row is still written after the object, and a refusal still deletes the object. A stream that carries a different number of bytes than it declared lands nothing.
  - A streamed connector upload into a hosted vertical goes to the new `POST /internal/connector-attachment-stream`. The body is the request stream and the metadata travels in `x-substrat-attachment-meta`. It sits behind the same gate as the other `/internal/connector-*` routes. A buffered upload still uses the multipart route, so older deployments keep working. A streamed upload to a deployment that predates the route is refused with a 501 that says to re-push it.

  Buffered callers are unchanged. Reading an attachment back out as a stream is not part of this change.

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

- bc36021: The platform's entry module now carries the wire-signing verifier (RFC wire-signing, step 1), inert until a deployment is given key lists. No upload gives one any yet, so every deployed vertical is served exactly as before: the entry hands the vertical the very request it received and writes nothing new.

  Once an upload gives a deployment key lists, the entry reads its state. In `dual` it serves a valid legacy credential as today and counts the envelope beside it, serves an envelope alone as the envelope says, and leaves a request neither proves to the vertical's own checks. In `signed-only` the envelope alone decides, with one fixed refusal for every reason. A fault of the version's own (no nonce store, or key lists that will not load) is counted in `dual` and the request handed on as it came, and answered with one fixed 503 in `signed-only`. Each judged request writes one `{ substrat: 'wire' }` line beside the invocation line.

  No observability reader returns the wire line. `ObservabilityReader.recentLogs` now answers `{ events, incomplete }` rather than the bare list: `incomplete` is `true` when the read stopped before it could vouch that no line of the window is missing (the Cloudflare reader's bounds on the queries it makes to fill a page the wire line was taken out of). `GET /observability/logs` keeps its list body and says so in an `x-substrat-logs-incomplete: 1` header (`LOGS_INCOMPLETE_HEADER`); an incomplete list is not guaranteed to be a prefix of the window, and means only that there may be more or newer lines. An implementation of the reader returns the object.

  `@substrat-run/contracts/wire-signing` gains the names a deployment's settings are read from (`WIRE_ROUTER_KEYS_VAR`, `WIRE_PLATFORM_KEYS_VAR`, `WIRE_AUDIENCE_VAR`, `WIRE_STATE_VAR`), `wireStateOf`, `wireEndpoint` (which kind and issuers an endpoint accepts, for the verifier and, later, the signers), `wireReplayOf` and `WIRE_REPLAY_FREE_CALLS` (each endpoint's stated replay policy: only a safe method or a listed read keeps no nonce), `decodeWireEnvelope` (the verifier's own decode, for reading claims before verifying them), a call's body given as a reader (`WireBodyReader`, read only once the signature, audience, time, method and target have passed), and the line's grammar (`WireVerificationLine`, `WIRE_OUTCOMES`, `WIRE_FAULTS`).

- 286f3b4: Add `@substrat-run/contracts/wire-signing`: the primitives of a proposed signed envelope for calls from the platform to a deployed vertical (RFC wire-signing). It covers the canonical encoding, the Ed25519 signer, the verifier and the nonce-cache interface. The verifier returns one refusal value for every failure the caller caused, and a callback receives the reason for metrics. A misconfigured deployment throws instead, including a call verified without a stated replay policy. Key forms, key ids and key lists are the scope-store envelope's. Nothing in the platform signs or verifies one yet, so no request is handled differently.
- 5f75359: The router and the control plane can sign what they send a deployed vertical (RFC wire-signing, step 2, the signers). Each is off until its own `WIRE_SIGN` setting is exactly `on`, and off it sends exactly what it sent before. On, the router puts a `route` envelope beside the legacy headers on every request it dispatches to a deployment, and a router `call` envelope on every peer invocation; the control plane puts a `call` envelope on every call it makes to a deployment. Each attempt is signed afresh. A signer whose key is missing or will not import never fails a request: it goes with its legacy headers, and the signer's log line says why, never the key. A call whose body is streamed (the connector attachment upload's streamed route) is not signed in this version: it goes with its legacy header, its body unread, counted `skipped`. No deployment is given key lists yet, so an envelope is carried and ignored, and every deployed vertical is served as before.

  `@substrat-run/contracts/wire-signing` gains `wireSignerOf` (a signer's whole decision: `null` while its flag is off; on, sign each request or hand it back whole with the reason it could not), `signWireRequest` (a fresh envelope on a request about to be sent, every other header kept, a call's exact body bound), `wireSigningOn` (the `sign` flag's one reading), `wireSigningKeyOf` (a signer's key, imported once per isolate), and `WIRE_UNSIGNED_HEADERS` with `wireUnsignedHeadersOf`: the field-coverage sample and a peer call's parent request id, listed by name as carrying no authority. It also gains `WireClaimsError`, which the encoder now throws for the claims it refuses (`canonicalWireEnvelope`, `signWireEnvelope`): a subclass of `Error` with the messages unchanged. A signer counts only that refusal as reason `claims`, and any other failure, a body that cannot be read included, as `error`. When an envelope alone admits a request, the platform's entry now hands each of these on, on its own kind of request and only when its value passes its reader's own check, and still drops every other unsigned `x-substrat-*` header.

  `@substrat-run/control-plane-api` gains `platformSignedFetch`: the `fetch` a `VerticalClient` for one deployment is given, which is the caller's own while the flag is off and signs every call for that deployment while it is on.

  The key tool gains the wire's two issuers as `pnpm wire-keys`, with a standby key per issuer (runbook `secrets/wire-keys.md`). Its `rotate --drop` refuses to print a list that would leave the key in use with no standby beside it, unless `--without-standby` is passed.

- bc629db: The control plane's uploads can give a deployed vertical what its entry needs to verify a signed envelope (RFC wire-signing, step 2, the uploader). Both uploads, a version's push and the in-place serve a promote does, give the script they go to the router's and the control plane's public key lists, its own name and the state `dual`, as plain configuration each upload rewrites, but only the deployments the control plane's new `WIRE_KEYS_ROLLOUT` setting names: none while it is unset or `off`, one vertical's as a canary (`canary:<vertical>`), or every one (`fleet`). A setting it cannot read gives none and says why in the error log. The lists are checked before they are given, by the function the entry loads them with, and lists it would refuse are not given; the log names the problem, never a key. No upload gives a state other than `dual`. Unset, every upload is exactly what it was before.

  Every upload also records what it gave, or why it gave nothing: the capability record a readiness report will read (RFC §7). `@substrat-run/contracts` gains `wireUploadSettings` and `WIRE_UPLOAD_STATE` on its `wire-signing` subpath, and the `wireAuthRecord` and `deploymentWireAuth` schemas and the `recordWireAuth` admin action. `@substrat-run/kernel` gains the optional `HostAdmin.recordWireAuth` (audited) and `listWireAuth` (access-logged, a page at a time by script name with the `ListPage` convention), with the directory table both adapters build (`DEPLOYMENT_WIRE_AUTH_DDL`); a vertical's records are removed with it. Both adapters implement them, and `@substrat-run/contract-tests` holds them to one contract, including a refused write or admin row rolling the record back. `@substrat-run/control-plane-api`'s `createControlPlaneApi` takes the settings as `wireUpload`.

### Patch Changes

- ecbed6e: An empty vertical slug was accepted at provisioning and then failed to parse when scopes were listed, and so were an empty kind and an empty name. Provisioning now takes the vertical a caller names in the registry's grammar (`verticalSlug`: lowercase letters, digits and hyphens, optionally prefixed by an owner slug and one `/`) and refuses anything else, an empty or whitespace-only string included; it refuses an empty or whitespace-only `kind` or `name` too, which used to be stored as given (an absent one still takes its default, and a value is stored as sent, not trimmed). Each refusal is `validation_failed` naming its field. The rules are held in `resolveScopeRecord`, which both adapters' `provisionScope` call, and at the edges that feed it: the `POST /scopes` body, the tenant-provisioner payload (`provisionTenantPayload.instance.vertical` and `.name`) and the sibling payload (`provisionSiblingPayload.name`). One new contracts schema, `scopeText`, is the kind and name rule in every one of those places. A null or absent vertical still means no vertical.

  A copy is not a caller naming a vertical: `ProvisionScopeInput.verticalSource` is `'input'` by default, and `'copy'` on the paths that re-provision with an existing scope's own stored vertical (a snapshot, in both adapters' `snapshotScope` and the snapshot route, and a sibling scope). A copy takes that stored value as the directory reads it (non-empty), so a scope stored before the grammar was held here, with a vertical such as `Todo`, is still snapshotted and given siblings as before. No request body carries `verticalSource`.

  A `provision-tenant` or `provision-sibling` platform request whose input cannot be provisioned is now settled `failed` at once, attributed `validation_failed`, instead of being retried each pass up to the attempt ceiling: a payload that does not parse (the fields named; both payloads now also name their `owner` as a principal id), and an input the provisioning would refuse. Each handler checks its whole input in one step before it writes anything (for `provision-tenant` the tenant and scope ids, the tenant it would create and the scope it would provision, after its capability check; for `provision-sibling` its scope id, slug and name), so such a request creates no tenant, grants nothing and leaves no scope row. Only that check's refusal is terminal: once a handler has begun writing, a throw is classified as before (a vertical's refusal transient, anything else pending), so the next pass finishes what was started.

  One directory row that does not read as a scope no longer stops a `runPlatformSweep` pass. `HostAdmin.listScopesReadable` is a new optional read that answers `listScopes`'s rows, except that a row which does not parse is returned in `unreadable` by its ids and the names of the fields that failed. Both adapters implement it through the kernel's new `readableScopes`. The sweep reads the directory through it, steps over such a row in every phase (the connector landing step and the router-kicked cross-vertical run included), and names it once per pass in `errors` as `scope-row` (at most twenty, then one line saying there are more). `listScopes` itself is unchanged and stays strict, and so does the default tenant reap, which clears the tenant's directory afterwards. An archived scope whose row does not read is therefore stepped over by the archived-scope reap and stays archived, named once per pass, until its row is corrected. `reconcilePendingHostnames` reads the dead scopes the same way: such a row still counts as dead, its hostnames are orphaned, and it is named in the result's `unreadableScopes` with its tenant, at most `UNREADABLE_SCOPE_ROWS_NAMED` (the sweep's cap, now exported) with the rest counted in `unreadableScopesUnnamed`. `unreadableScopeRowContractSuite` and `storedVerticalCopyContractSuite` hold both adapters to this.

## 0.159.0

### Minor Changes

- 6aad0fb: Record bounded, credential-free authentication checks on request invocation logs. Bearer verification distinguishes invalid issuer/audience, expiry, signature, discovery/key failures and app/delegation policy refusals; MCP records caller-resolution outcomes and early refusal problem codes. Request details show these checks, including a verified token followed by a caller refusal. Authentication responses and admission policy are unchanged.

  Upgrade and re-push a vertical with the updated auth and host packages to produce the diagnostics. Older lines remain readable and do not imply authentication succeeded.

## 0.158.0

## 0.157.0

### Minor Changes

- 156febd: Discover the per-instance sign-in issuer through the standard auth route by default when mounting MCP. Publish protected-resource metadata and challenge unauthenticated clients with its URL, so team-auth-server clients can register themselves without per-vertical discovery wiring. Existing deployments must update both host and auth packages and redeploy. Explicit issuer overrides, audience validation, and operation permissions are preserved.

### Patch Changes

- d0af665: Let a vertical's owning team enable or disable transactional email in the dashboard under Settings → Permissions. Check app-management access before changes and registry ownership at the control plane; retain staff overrides and keep deploys from changing the grant. Explain the dashboard action when email delivery is refused.

## 0.156.0

### Minor Changes

- c5052f9: Persist a role definition's holder in both directories and the scope permission projection. Newly defined roles record `person` when omitted from the declaration; legacy rows keep the prior runtime decision until redefined. The platform role door now distinguishes an explicitly person-held role from a system-held role when all its keys are reserved.

  A role made only of reserved keys must declare `holder: 'system'`, or the platform door refuses it; roles defined before the migration are unaffected until redefined.

- 1344288: Carry each loaded module's permission and owner-grant declarations in the deploy manifest. At publish, the control plane derives the registry's key rows from those declarations and refuses disagreements in keys, descriptions, declaring modules or holder marks (#2446, step 1). Module owner grants are checked against reserved keys too.

  The field is optional so manifests from older CLIs remain accepted without this consistency check. The declarations are supplied by the builder. A later step will verify known engine manifests; third-party modules remain author-asserted.

## 0.155.0

### Minor Changes

- 6933146: A vertical can now declare how a provider's connections land in it: `connections: [{ provider, operation, permission, options? }]` in a module manifest. The declaration is part of the permission registry, so `PERMISSIONS.md` renders it and the permission digest moves with it. On each connector pass the platform grants every live connection of the provider the declared key on each primary, active install, and binds it through the connector's own checked bind. It writes only what is missing or different. Connections created by Connect, a connect link or the dashboard door now land with no operator step.

  A connector sweep's row now reports what happened instead of `ok` whenever the sweeper returned: `skipped` when the connection has no binding, and `failed`, naming each scope, when a scope could not be landed in or a declared landing could not be granted or bound.

  Fortnox sweeps open the bound company's own connection. A Fortnox binding records the connection's `externalAccountRef`, so a bureau with several companies connected to one vertical no longer fails every company's sweep with "multiple live 'fortnox' connections". The probe and credential summary open the named company too.

- 35bdba2: `defineOperations` refuses an unpaged list read whatever wraps the array, and refuses an output it cannot read (#2436). The paged-list gate (#811) used to look only at a top-level `z.array(...)`, so an array under `.optional()`, `.nullable()`, `.default()`, `.readonly()`, `z.lazy()` or a union was never refused, and nor was a `z.custom()` output, which can hold anything.

  **What is refused now.** An operation with no `paged` whose output is:

  - an array under any of `.optional()`, `.nullable()`, `.nullish()`, `.default()`, `.prefault()`, `.nonoptional()`, `.catch()`, `.readonly()`, `z.promise()`, `z.lazy()`, a pipe's out side, an option of a union (`array.or(z.null())`), a side of an intersection or an element of a fixed tuple. The refusal names the wrapper.
  - a `z.record()`, `z.map()`, `z.set()`, a tuple with a rest element or an object with a `catchall` (a record by another spelling; `looseObject` and `strictObject` are not one): a container whose size the caller does not bound.
  - an output the gate cannot read: `z.custom()` (and `z.instanceof()`), `z.any()`, `z.unknown()`, or a transform (`.transform()`). A pipe is judged at its out side, which is what the handler returns: `array.pipe(object)` is accepted, `array.transform(fn)` is not.
  - a `z.lazy()` whose getter throws, or a schema nested too deep to judge.

  A module that declares such an output stops loading, with the operation's name in the error. The remedy is the same as for a bare array: declare the entry schema as `output` and add `paged`.

  **What is not.** An object with an array inside it, and a wrapped object, are untouched.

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

- 34c4455: A key reserved to a system principal (`holder: 'system'` on its declaration) is now refused at push, not only by `lint:permissions` (#2430).

  - `substrat push` (and `push --check`) refuses before anything uploads, in the lint's own words, naming each grant and the module that reserved the key:

    - a role a person can hold, an entity grant shape, or an owner grant (a module's `ownerGrants`, or the package's `substrat.ownerGrants`) that holds a reserved key;
    - a role declared `holder: 'system'` that holds anything else, or nothing.

    A `substrat.ownerGrants` that is not a list of keys is refused by both, naming the field, rather than read as no owner grant.

  - The registry a push ships carries the reservation: a reserved key's row and a system-held role's row say `holder: 'system'`. Both are left out otherwise, so a vertical that reserves nothing ships the registry, and the permission digest, it had. `push --check` prints the marks.
  - The platform's push routes refuse the same, read off those rows:
    - `pushedPermissionRegistry` covers roles and shapes;
    - `pushedOwnerGrantProblems` covers the manifest's `ownerGrants`.
      A registry from a CLI that predates the marks carries none and is refused nothing.
  - The diff a promote shows (the dashboard's promote dialog, Permissions tab and Deployments ledger, the console, `substrat promote`) itemises two changes it used to leave out:

    - a reservation moving on a key both versions declare (`reservationChanges`);
    - a role moving between a person's and a system principal's (`roleChanges[].holder`).

    A key that arrives already reserved is marked where it is added (`reservedAddedKeys`), and a role held by a system principal whose holder did not move, a new one included, is marked as one (`roleChanges[].systemHeld`), so no reader shows it as a person's role holding a reserved key.

  - The rule itself is exported from `@substrat-run/contracts` (`reservedKeysOf`, `reservedKeyOffences`, `reservedKeyMessage`, `ownerGrantSets`, `declaredOwnerGrants`), which `lint:permissions` now reads too.

### Patch Changes

- 1872bb7: An Auth Server install now gets platform-provided social sign-in without anyone registering anything: GitHub (and later Google and Apple) through the platform's social relay at `id.substrat.net`, offered on the install's **Sign-in providers** screen as a switch that starts off (#1544).

  **Auth Server.** A new platform delivery, `substrat:social-relay`, carries the install's client at the relay and the providers the relay serves. Each provider becomes a `<provider>-relay` sign-in provider, created switched off.

  - A later delivery keeps the operator's three decisions (enabled, creates accounts, trusted email) and replaces only what the platform owns.
  - A provider of the operator's own under the same id is never touched. One configured against the relay by hand is adopted.
  - A provider the relay stops serving is switched off.
  - On the screen, these providers say "provided by Substrat". They show the switches and no credential form, and cannot be removed, only switched off.
  - A delivery without a secret keeps the one held. When none is held, `/internal/configure` answers 409 `social_relay_secret_needed`.

  **Control plane.** `socialRelay` on `createControlPlaneApi` reconciles one install's client at the relay:

  - It reads the relay's live providers and builds callbacks from the install's active hostnames. A custom domain counts only once Cloudflare reports it verified, asked at that moment.
  - It ensures the client under `scope:<scope id>` and delivers the entry. The secret is rotated only when the install answers that it holds none.
  - It runs when a hostname of an Auth Server install becomes active, through the bind, verify and status routes and the hostname sweep (`reconcilePendingHostnames` takes `onActivated`). That covers install time and every custom domain.
  - Two staff-only routes, `POST /tenants/:t/scopes/:s/social-relay` and `POST /social-relay/reconcile`, reconcile one install or all of them, for example after the relay gains a provider.
  - The worker reaches the relay through a `SOCIAL_RELAY` service binding, with `SOCIAL_RELAY_ORIGIN` set per environment.

  **Relay.** New endpoints:

  - `GET /providers` lists the providers it can serve, with their endpoints.
  - `PUT /internal/clients/by-ref/:ref` ensures one client per install, returning the secret only on create.
  - `POST /internal/clients/:id/secret` rotates a client's secret.
  - A client now takes up to 64 redirect URIs.
  - A disabled client stays disabled through any reconcile.

## 0.153.0

## 0.152.0

### Minor Changes

- 482e9b7: A manifest's permission declaration may say `holder: 'system'`: the key is reserved to a system principal, and `lint:permissions` refuses it in any role a person can hold and in any entity grant shape. Additive: a declaration without it means what it meant before, anyone may hold the key. `engine-assistant` declares it on `assistant:run`, which replaces the table of reserved keys the permission checkpoint used to keep. A vertical built from its model reserves a key of its own through `manifestOperations`, whose `permissions` now also take `{ description, holder: 'system' }`.

## 0.151.0

### Minor Changes

- 4efc88d: `PERMISSIONS.md` names the key each operation checks. A new Operations section lists every registered operation with the key it declares, and what that check narrows to: the scope, one record (id from an input field, or resolved in the handler), a whole ref, or a walk over rows. An operation whose handler checks a key with nothing declared is listed as "checked in code, not declared", never given a guessed key. To make this readable, the bound operations a module registers now carry the check each operation declares (`operationChecksOf` in `@substrat-run/contracts`, read the same way as the concurrency map), and the host itself ignores it. `substrat changeset` and `lint:changeset-bump` read the section: an operation moved to another key, narrowed differently, added or removed is a permission change, at least minor and listed for review. `substrat plan` shows each lifecycle transition with the key its operation checks and the roles and per-record grant shapes holding it. `@substrat-run/model-view`'s `parsePermissions` returns the section as `operations`.

### Patch Changes

- 8273013: `problemForStatus(426)` is titled `Upgrade required` instead of the class-wide `Request failed`.
- a667881: A Python store-driver release may carry `python_modules/<path>` beside its one `driver_` package. The upload sends those as Data modules, and the release sha256 covers them. The source commit vouches for the driver package and the pyproject/lock it was installed from; `python_modules/` is install output, so `substrat store-driver upload` does not hold it to the commit, skips the two markers `pywrangler sync` writes there, and says the sha256 alone vouches for those bytes. The workers runtime SDK stays out of the bundle: the script imports it from the runtime the upload selects.
- f614b00: Prepares the graph store driver's registration. No store driver is registered yet, so a push that declares `driver: 'graph'` is still refused with "declares driver 'graph', which is not registered".

  `assertScopeStoresRegistered`, `assertDeclaredScopeStores` and `assertSandboxContract` take the registry they judge against, `STORE_DRIVERS` when none is passed, and the control plane's deploy route and both uploads read its `storeDrivers` option.

  Once a driver is registered, a scope whose running version cannot be named, or whose manifest cannot be read, answers 503 before a backup, a full export, a snapshot, a reap, a restore, a subject erasure, the storage gauge or a sweep's wipe only where a version of its vertical has declared a store. A scope of a vertical that never declared one proceeds as it did before stores, and a vertical whose declarations cannot be read still refuses.

## 0.150.0

### Minor Changes

- 52cc41f: A trace sink can say what it wants beyond the default: `TraceSink.capture.sqlParams` asks a host to send the values bound to each statement, and a host sends none unless it is asked. Every recorder stamps a step on one time axis: the layer that starts the request calls `markTraceStart`, and `traceOffsetMs` counts from that mark, so a step recorded by the scope host and one recorded by the HTTP layer agree on zero. An outbound step can carry the failure class (`reason`), and a head patch can carry `stepsDropped`, so a truncated list reads as truncated. A refusal on an entity check also names the entity grant that would have allowed it.
- 9024575: A request trace has a shape. `requestTrace` is the head of the hosted invocation line (#1746, same field names) plus the steps inside the call: permission checks, SQL, emitted events, log lines, validation errors, outbound and store calls, and the error that ended it. A hosted record can fill the head alone; `capture` says what a recorder kept. `TraceSink` and `TRACE_SINK_KEY` are the seam a host records through: a host reads one slot on `globalThis` and does nothing when it is empty. Both are also on the new zero-import subpath `@substrat-run/contracts/trace-sink`, which a bundle without zod can use. Nothing records a trace yet.
- 5f77e74: A role definition may declare `holder: 'system'` (absent still means a person). A system-held role is the one role that may carry a key reserved to a system principal, and `lint:permissions` renders it in its own section of `PERMISSIONS.md`. Additive: no existing role changes meaning.

## 0.149.0

### Minor Changes

- 0292dc0: A Microsoft 365 connection's certificate can be rotated before it lapses, without mail stopping (#2100).

  `@substrat-run/connector-microsoft365`: a save within 30 days of the current certificate's end, or one that sends `rotateCertificate: 'yes'`, generates a second keypair beside the current one. The current certificate keeps signing, and the connection's expiry stays its end. A later save signs in with the new certificate, and once Entra accepts it, it becomes the current one and the old key is dropped. If Entra refuses it, or cannot be reached, both stay as they were. Once the current certificate has lapsed, the new one takes its place at the next save. Sending signs with the new certificate when the current one has lapsed, or when Entra says the current one is no longer on the app registration. The probe signs in with the current certificate only and reports, through a check that is not recorded as the connection's health, whether Entra accepts the new certificate yet. A send's sign-in is recorded as one use, its deciding attempt, so the current certificate's expected refusal during a rotation does not count against the connection. A save that switches to the new certificate generates no further one. The credential summary shows both thumbprints and both ends. A caller can never supply either key. `prepareMicrosoft365(options)` builds the `prepareCandidate` hook with its sign-in.

  `@substrat-run/contracts`: `connectionCertificate` gains an optional `next` (`pem`, `thumbprint`, `notAfter`), the certificate being rotated in. The top-level fields still describe the certificate in use, so a consumer that ignores `next` shows the same thing as before.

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

- 2e503da: Scope-store keys can be judged without parsing error text. `scopeStoreSignerPublicKey(pkcs8)` names the raw public key and key id a signing key signs under, derived exactly as `issueScopeStoreEnvelope` derives them. `scopeStorePublicKeyProblem(key)` returns why a store refuses one configured public key (`empty`, `length`, `small-order`, `non-canonical`), and `parseScopeStorePublicKeys` is built on it. `ScopeStoreKeyError` now carries a `reason` (`encoding`, `not-pkcs8-v1`, `not-ed25519`, `no-public-half`, `small-order`), and a signing key whose public half is a small-order point is refused as a `ScopeStoreKeyError` instead of a plain `Error`. A signing key must be exactly the 48-byte Ed25519 PKCS8 v1 form `generateScopeStoreKeyPair` writes: the signer used to pass whatever the runtime's DER parser tolerated, trailing bytes included, and runtimes differ there.
- 9ceb545: Upload links: four tightenings after the first release's review.

  **A family no longer admits an active type.** In an `uploadLinks.contentTypes` allowlist, `image/*`, `text/*` and every other family now leave out the types a browser runs rather than shows: HTML, `text/xsl`, `multipart/x-mixed-replace`, the types a browser sniffs for HTML (`application/unknown`, `unknown/unknown`), every XML type (`text/xml`, `application/xml` and any `+xml` subtype, such as `image/svg+xml` or `application/xhtml+xml`) and every WHATWG JavaScript MIME type (`text/javascript`, `application/javascript`, `application/x-javascript`, `text/ecmascript` and the rest). An exact entry still admits one on purpose (`['image/*', 'image/svg+xml']`). An absent allowlist still admits every well-formed type, these included. The rule is `isActiveContentType` in `@substrat-run/kernel` (`ACTIVE_CONTENT_TYPES` plus every `+xml`), and `uploadContentTypeAllowed` applies it in both the route and the redemption, to the type normalized by `normalizeUploadMediaType` (parameters, whitespace and case dropped, and `image/jpg` spelled `image/jpeg`), which is also how a redemption records it, including one a host makes by calling `redeemUploadLink` directly. An allowlist entry spelled `image/jpg` therefore never matches. A type that is not exactly one `type/subtype` after that (`isMediaTypeEssence`: a comma-separated list, a comma or whitespace after the subtype, a NUL, CR or LF, a missing or extra part, or a `*` wildcard, which only an allowlist entry may be) is refused by every allowlist, an absent one included, and the route answers 415. A link minted under a family that a vertical relied on for SVG or HTML now answers 415 for those files. Name the type to keep taking them.

  **A wrong path is the same 404 whatever the link's state.** The target named in the path is judged before whether the link is pending, used, expired or revoked, so a spent link at another entity's path now answers 404 (`upload_link_wrong_target`) instead of 410. `ScopeHost.inspectUploadLink` takes an optional fourth argument, the target, and both adapters judge it in the kernel. A wrong path still spends nothing.

  **A malformed secret never reaches the scope.** The route checks the secret's shape (`isUploadLinkSecretShape` from `@substrat-run/contracts`: `sbup_` and 43 base64url characters) before it resolves the host or the scope. It answers the same 404 an unknown secret gets. The kernel holds every lookup to the same shape.

  **`mountUploadLinkRedeem` no longer takes a `path` option.** It always listens at `/api/attachment-uploads/:entityType/:entityId/:secret`, the path `mintUploadUrl` returns and the one whose secret `invocationLog` redacts. A custom mount matched no minted URL and wrote its secret to the log. `invocationLog` now also redacts any path segment that starts with `sbup_`, wherever it sits.

  `uploadLinkContractSuite` adds cases for the principal-only mint and revoke (a consumer is refused both), redemption from another scope and another tenant, the active-type rule and the target-before-state answer, all run by both adapters.

### Patch Changes

- b190e40: A Microsoft 365 connection can read and write files in one Teams channel's folder of the tenant's SharePoint site (#2101).

  `@substrat-run/connector-microsoft365`: `bindMicrosoft365Scope` binds a scope to one folder, named by its drive path under the site's default document library and held by its item id from then on. A vertical writes by emitting `microsoft365.channel-files-requested` (`microsoft365FilesRequested`: a `directory` under the folder, up to 20 `files` by attachment id with each attachment's `size`, and a required `conflict` of `replace`, `rename` or `fail`). Files are at most 50 MB each and 100 MB per event, checked on the declared sizes before any byte is read (a declaration that is not the attachment's own size is refused once that attachment is read, since the platform hands over its bytes whole), and an attachment may be named once. The dispatch uploads the files one at a time, in one request up to 4 MB and by upload session above, and keeps a ledger keyed on the event id. A redelivery takes an existing file as its own only when this app wrote it and its size and QuickXorHash are the bytes being sent. A `rename` conflict uses a suffix derived from the event, never one Graph picks. `sweepMicrosoft365Files` follows the library's change feed a page at a time, saving where the next page starts after each landed page and stopping at a page budget per call (`SYNC_PAGES_PER_CALL`); a folder newly inside has its children read a page at a time under the same budget. A held item the feed does not account for (one a full pass never presents, or one a page shows somewhere it cannot place) is looked up in the drive on its own before anything lands for it, under its own budget (`SYNC_VERIFY_PER_CALL`). An item is deleted only on an answer about that item: its own deleted facet in the feed, or its own lookup finding nothing; never on a folder above it or a re-read's silence. A transient lookup error stops the pass with nothing deleted; a refusal that will not pass by itself (400, 403, an enclosing folder that cannot be read) keeps the item held, lets the pass finish, and is counted in `lastSync.unplaced`. It is asked again only on a later full pass or when the feed mentions it again, at most `MAX_UNPLACED_ATTEMPTS` times; after that it stays held as last seen, never deleted, until the scope is bound again, which clears the refusals and starts a full pass. A folder's own answer lands even while it still holds such items, which stay held. It lands each change in the folder through the binding's operation as the connection (`microsoft365ChannelChange`: `upsert`, `content` and `delete`), at least once and keyed by item id, with file contents uploaded as attachments on the entity the operation names. A path outside the folder is refused before Graph is called. Items outside the folder are never stored or logged. A deleted folder makes the binding refuse rather than fall back to the library root, and an unbind or re-bind during a pass is never written over. `registerMicrosoft365FilesConnector` and `declareMicrosoft365FilesConnector` register the dispatch on a host that runs it, or for routing only on one that does not.

  `@substrat-run/control-plane-api`: the connection bindings route takes a `folder` for a Microsoft 365 connection, and only for one. `@substrat-run/contracts`: the binding audit entry carries it. `@substrat-run/control-plane-client`: `ConnectionScopeBindingInput` gains an optional `folder`. `@substrat-run/cli`: `substrat connection bind` takes `--folder`.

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

- c7eb5fa: A promote acknowledgement now answers one review. The review a promote shows is computed against the version prod points at when it is read, and a promote by someone else in between used to leave the acknowledgement standing for a diff that was no longer the one applied. The migrations read (`/versions/:id/migrations?base=`) now answers a `review` binding beside the diff it shows: the base version and a digest of the stored rows the review was computed from (each side's id, permission and migration digests, and every stored migration with its declared moves and discards). A promote carries it as `acknowledge.review`, and the control plane recomputes the digest from its own rows and refuses, as `precondition_failed` with reason `promote_review_stale`, when prod no longer points at that base or the digest differs. The sent digest is only compared, never read as the diff. The channel pointer now moves by compare-and-set, in one transaction with its history row: of two promotes judged against the same base, one moves the channel and the other is refused as stale and records nothing, where both used to land.

  **Behaviour change:** a migration acknowledgement without a binding is refused when the migration digest moved (`precondition_failed`, reason `promote_review_unbound`), because it is the acknowledgement that lets a migration, and any data loss it declares, reach live data. An older `substrat promote --ack-migrations` is refused that way, and the refusal says to upgrade to a CLI release whose `substrat promote` supports `--review` (this one). A permission-only acknowledgement without one is still honoured, so an older client keeps promoting where no migration changes; a binding, when sent, covers the permission diff too.

  `substrat promote` prints a `--review <token>` with every refusal that prints the diffs, and takes it back with `--review`; a stale or unbound refusal prints the diffs as they stand now, with the new token. The dashboard's promote dialog sends the binding with every promote, and when prod moved it reads the review again and asks again from scratch, saying so, with nothing ticked carried over. The console's promote dialog binds its acknowledgement to the review it read and, refused as stale, reloads the channel and shows the new review. The refusal's header line in `substrat promote` now quotes a version id that is not a plain id, as the migration listing already did.

- 439efc1: A scope rebind's migration acknowledgement now answers one review, as a promote's does. `GET /tenants/:tenantId/scopes/:scopeId/rebind-review?vertical=<target>` returns what the rebind would apply: the target vertical's serving version over the version the scope is bound to, each migration with its SQL and declared moves and discards. Beside it is a `review` binding: the scope's bound version, and a digest of both sides' stored rows that is taken under its own tag, so a promote's binding is never accepted as a rebind's, or the reverse. `POST …/rebind-vertical` takes it as `acknowledge.review`. The control plane recomputes the digest from its own rows and refuses with `precondition_failed`, reason `rebind_review_stale`, when the scope is no longer bound to that version or a promote on either vertical has moved what the review showed. The read follows exactly the rebind's own visibility. It is one shared rule: a workspace credential needs to be able to read both verticals (its own, or a listed one), and everything else answers the same 404, for the read and for the rebind. The migration SQL itself is shown only to staff and to an owner of both verticals; anyone else gets `migrations: null` and `migrationsWithheld: true`, with the digests-differ fact and the binding, so a workspace can still acknowledge and rebind onto a listed vertical.

  A rebind now moves the scope's route and its version pointer in one write. That write is conditional on the scope still being bound to the judged version and on the target still serving the judged version, on both adapters (`bindScopeVersion` gains the additive options `servingRef` and `expectedServing`). Before, these were two writes, and a promote on the target landing between them left the route on the new script and the pointer on the old vertical. A promote that lands while the data is being copied now refuses the rebind as stale; the scope keeps serving from where it was, and both copies are kept.

  **Behaviour change:** an `ackMigrations` without a binding is refused when the two migration digests differ (`precondition_failed`, reason `rebind_review_unbound`). The refusal says to upgrade to a CLI release whose `substrat scope rebind` supports `--review`, which this one does. `substrat scope rebind` prints the migrations and a `--review <token>` with every digest, stale or unbound refusal, and takes it back with `--review`. The dashboard's and the console's Move dialogs now read the review before they ask and show the migrations. They send each install's binding, and when a version changes under them they read the review again and ask again from scratch.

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

## 0.148.0

### Minor Changes

- ad3ca19: Adds the assistant's stream protocol, **experimental**, at the subpath `@substrat-run/contracts/assistant-stream` (not exported from the package root, and still free to change there). It holds `assistantStreamBody` and `assistantStreamEvent` (the events a chat thread is made of: user message, turn start and finish, steps, text, tool calls, approval requests and their resolution, sources, provenance and budget notices); `readAssistantStreamEvent`, which a client reads with, so an event type or enum value it does not know is skipped rather than thrown on; and `isRestingEvent` and `ASSISTANT_STREAM_VERSION`, which a stream states on `turn-start`. It also holds `approvalDigest` and its own encoding, `approvalEncoding`. The digest is the SHA-256 an approval is bound to: a tagged tuple of the deployed version, the approver, the thread, the step, the call, the operation, the expiry, a nonce and the input, pinned by fixed vectors. Events are size-bounded, and a source link must be `http(s)`. Nothing existing changes.
- c4a0352: An operation can mint a single-use, short-lived upload URL for one attachment on one entity, so a caller with no session (an MCP client's shell, a `curl`) uploads a file without sending base64 through a tool call. An `attachmentTargets` entry opts in with `uploadLinks: { maxBytes, contentTypes? }` (at most 25 MiB; absent, a mint is refused), and `ctx.attachments.mintUploadUrl({ entity, filename?, maxBytes?, ttlSeconds?, visibility? })` returns `{ id, secret, path, expiresAt, maxBytes, filename }`. It checks the target's `writePermission` on the entity as the caller, for a principal only, and lives ten minutes by default and an hour at most. `ctx.attachments.revokeUploadLink` and `ctx.attachments.uploadLinks` take a link back and list them, never with the secret.

  `mountUploadLinkRedeem` from `@substrat-run/vertical-host` mounts `PUT`/`POST /api/attachment-uploads/:entityType/:entityId/:secret`. It reads the body under the link's size, decides the media type (the request's, else the extension, else the bytes; PDF, PNG, JPEG and GIF must match their bytes) and hands it to `ScopeHost.redeemUploadLink`, which writes it through the ordinary attachment write: bytes first, then the row and `attachment.added` in one transaction, authored by the principal who minted the link and checked against the target's `writePermission` as them again at redemption. The link is spent in that same transaction, so any refusal leaves it unspent. Answers: 201, 404 (unknown secret, or a path naming another target), 410 (used, expired or revoked), 413, 415, 403. The answer is `no-store`, carries no `ETag` or `Location`, and drops the CORS headers an outer layer set. `invocationLog` writes the secret segment of that path as `[redacted]`.

  Only the secret's SHA-256 is stored, in the new kernel-owned `_substrat_upload_links` table, and a module that persists the secret is refused as it is for `ctx.capabilities`. A copy of a scope starts with no links. Three kernel-authored events, `attachment.upload-link-minted`, `attachment.upload-link-redeemed` (written with the `attachment.added` it caused, and naming the attachment) and `attachment.upload-link-revoked`, join the reserved set. `ScopeHost` gains `inspectUploadLink` and `redeemUploadLink`, both optional like `getCapabilityAttachments`. `lint:permissions` renders an _Upload links_ section for a vertical that declares one, and `@substrat-run/contract-tests` adds `uploadLinkContractSuite`, which both adapters run. Existing upload routes and their behaviour are unchanged.

- f855218: A query gateway for the Tier-2 lake (part of #1334). `GET /tenants/:tenantId/lake/events` reads one tenant's events from `kernel.events`, newest first, with filters for scope, event type, entity, actor, operation, version, impersonation and an `occurred_at` window, paged by event id. The tenant is the path segment and nothing else: `lakeEventsInput` has no tenant field and refuses unknown keys, the gateway builds every statement itself with `tenant_id = '<tenant>'` as its first condition and only values from a quote-free alphabet, and an answer holding any row of another tenant is refused whole. It returns the event envelope only: no payload, `subject_id`, authorization chain or impersonation record until erasure reaches the lake. Every read writes a K-24 access row (`lakeEvents`, a new arm of `delegatedReadRecord` whose scope may be null) before anything is returned, and a failed write fails the read. The route is staff only. It answers 501 unless the host passes a `lakeQuery` engine. `createR2SqlEngine` is the R2 SQL engine for that seam, and it has not yet been run against a real lake.
- a8b0842: Add a staff/service API and `substrat connection bind|bindings` for existing Planima and Fortnox connections. Verify the landing permission in the serving scope before binding, reject copy or mismatched-vertical targets, and audit binding changes. Read hosted connector permissions from the serving deployment rather than the control plane's placeholder scope. This door does not grant new authority or change sweep cadence.
- 00253e0: A scope-store call carries an Ed25519 signature over the audience, the key id, the store script, the object name, the operation, the body, the issue time and a nonce (#2287). The router signs audience `caller` and the control plane signs audience `platform`, each with its own key. A store script holds only public keys, a list per audience so a key can rotate, and checks every call with `verifyScopeStoreCall`. A public key listed for both audiences, or spelled in non-canonical base64url, is refused (`scopeStorePublicKeysFrom`). `PlatformScopeStoreDispatch.hmacKey` is now `platformKey`, a PKCS8 Ed25519 key. The name-only `signScopeStoreName` / `verifyScopeStoreName` and the `./scope-store-mac` subpath are removed.

### Patch Changes

- a9cbb6d: A scope-store kind's release is stored, canaried and rolled out by a person (#2300). `substrat store-kind upload` stores a kind's package under its sha256, before or after its pin lands; `rollout` canaries a pinned release on the platform's own object through every reserved operation, then moves every vertical that declared the kind, holding the kind against pushes while it does; `rollback` returns to the immediately previous good release. A failure returns the verticals already moved. Each pin now names the `schema` its release migrates to, and no move lowers it.
- 1bf5425: When a vertical declares a scope store, its store script is put in place before the vertical itself is uploaded, on a push and on a serve (#2210). The script is a Python worker. Its entry checks the envelope with the same verifier the JavaScript entry uses.

  A store kind's registration now pins its releases as D-63 requires: each release is pinned by the sha256 of its bundle (`storeKindReleaseDigest`, which also covers the module the entry imports) and by the source commit it was built from. Module names in a release are printable ASCII. Every upload re-hashes the bytes it is about to send and refuses bytes that are not pinned. A push or a serve never moves a store script to another release. If the platform's entry or a key list changed, a push or serve rebuilds the script at the release it already runs. A kind with no release to run is refused.

  A release's modules must sit in one `kind_<name>/` package. A store upload failure is recorded as an ops failure and stops the vertical's upload.

## 0.147.0

### Minor Changes

- 9926c53: A list of any length is one SQL parameter (#2248).

  A Durable Object refuses a statement that binds more than 100 parameters, so
  `WHERE id IN (${ids.map(() => '?').join(', ')})` passes every test with a small fixture and
  fails the first hosted call whose list outgrew it.

  - `inList(values)` from `@substrat-run/contracts` returns `{ sql, params }`: write
    `id IN ${list.sql}` and bind `...list.params`. The list travels as one JSON array and is
    read back with `json_each`, which is SQLite's own and runs the same on both adapters. An
    empty list matches nothing. Strings and finite numbers only; `NaN` and `Infinity` throw
    rather than turning into `null`. Pass values in the column's own type: a numeric column
    converts a numeric string, but a TEXT column never matches a number, so pass TEXT ids as
    strings.
  - `boundary-lint` rule **R12** refuses a hand-built `IN (${…})` placeholder list in module
    code and names `inList`. A list of fixed, short length opts out in a
    `boundary-lint-allow R12` … `boundary-lint-end R12` block.
  - On the node adapter, the bound-parameter refusal now names the way round it after the
    Durable Object's own words. The message still starts with `too many SQL variables at offset N: SQLITE_ERROR`.

- cb957bc: A vertical can declare `scopeStores`: one platform-run object per scope, a binding plus a kind. The only kind is `graph`, and it has no default. A hosted upload carries no store binding: the vertical's calls go through the platform. A binding already used by another store is refused, and so is `ATTACHMENTS`. A kind with no registration is refused by the push and again by the control plane. No kind is registered yet, so declaring a scope store does not deploy one.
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

### Patch Changes

- 8ff761c: The control plane now refuses a vertical's own durable-object binding that takes a per-tenant or scope store's name, as the push already did. Both use `storeNamesOfBindings`. A scope store's error envelope is read only with a status from 400 to 599, and a `StoreError` carries the store's body to a client only for a 4xx whose JSON is at most 1 KiB (`STORE_BODY_MAX_BYTES`). Both adapters start and stop scope-store runners through `scopeStoreLifecycleOf`. A retried start no longer starts a runner twice. `close` waits for a start in flight, so no runner starts after it, and then calls `stop` on every runner even when one throws, reporting several failures as an `AggregateError`. An own durable-object binding is also compared with the injected per-tenant and scope runtime names, as every static binding is.
- 5b1c20f: Scope-store script names. `scopeStoreScriptName(vertical, kind)` gives each (kind, vertical) pair its own script name, and two different pairs never share one. The name carries no release and no version, so a new release of a kind is planned into the same script. The `substrat-store` script names are reserved: a vertical slug that would deploy under one is refused at registration and at push, and a tenant slug inside that name space is refused when the tenant is created. A store kind id is `[a-z0-9]+` (`storeKindId`), and a kind registration no longer names its own script.

  The control plane gains `scopeStoreUploadPlan`, which lists the store scripts a vertical's stores need, and `verticalUploadBindings`, which both of a vertical's uploads now use. A declared scope store adds no binding to a vertical's upload, and `scopeStoreScriptBindings` is removed. Nothing uploads a store script or signs a store call yet, and the plan carries no Durable Object migration. Objects stay put across a kind's releases only because the script name and the object name are both stable.

  The name MAC helpers in contracts are internal and not a supported API.

## 0.146.0

### Minor Changes

- 381f120: Peer calls now find an app installed under its tenant-pinned name. A push pinned to a tenant registers the vertical as `<tenantSlug>/<slug>`, while `substrat.calls` and `peers` usually name the bare `<slug>`. The resolver used to report such a target as "not installed in this tenant", the app's peer panel showed an empty target picker, and an explicit binding was refused.

  A bare name now also matches the pinned spelling, but only in the calling app's own tenant, using the directory's slug for that tenant. It never matches another tenant's `<other>/<slug>` (a listed vertical someone else owns), and never the reverse: a declared `acme/crm` does not match a bare `crm`. An exact install wins over the pinned one, so a tenant running both still resolves. Two pinned installs stay ambiguous until one is bound. The rule is `peerVerticalSpellings` / `samePeerVertical` in the kernel. It applies to the router's call, a queued call in the drain (`resolvePeerInstance` on both adapters), explicit bindings and the dashboard's peer panel. A caller whose bare slug resolves to its own scope is refused as a self-call, on both legs. `resolveVerticalInstanceFrom` and `resolvePeerInstanceFrom` now take the tenant as `{ id, slug }`. Pass `slug: null` to match names exactly.

  At the target's door, `verticalCaller` gains an optional `tenantSlug`. Only the platform sets it, from the directory. `peerCallerAt` maps a pinned caller onto the bare `peers` entry it matches. A declaration naming the caller's full registered spelling still wins. A door built before this ignores the field and matches exactly, as before. A peer-called target is now dispatched under its registered name, the same name its public dispatch uses.

  Cross-vertical event edges keep exact matching, and so does `HostAdmin.resolveVerticalInstance`, their read.

- a55d75e: Every response to a stamped request now names its request (#2192).

  The id the platform mints for a request, the invocation id the dashboard's request view opens, goes out as an `x-substrat-request-id` header (`REQUEST_ID_HEADER`) on every response the request gets. That covers an operation's answer, a refusal, an error the envelope rendered, a vertical's own routes and a response passed straight through. The platform's entry sets it, so a hosted vertical carries it after the next control-plane deploy without a new push, and the `invocationLog` middleware sets it where no platform entry runs. A cross-origin browser reads it only where the response exposes it: `mountPublicSurface`, which answers CORS for the vertical, now exposes it, and a vertical that answers its own CORS lists `REQUEST_ID_EXPOSED_HEADERS`.

  A problem body rendered for such a request carries the same value as `requestId`. That includes a refused permission's 403, which `mountOperations` answers through `mountPlatformSurface`'s envelope, and a vertical's own `problemResponse`. It is a new optional member of the `problem` schema, so every published OpenAPI document gains it.

  Module code reads the same id as `ctx.requestId`. In an operation it is the request's id, and `null` on an in-process call that carried none. In a consumer it is the delivery's id, the one its invocation line carries: the originating request's when the event is delivered inside that call, and a freshly minted one on a retry, a drain, or the tail of a call that carried no id. In a schedule run it is the run's id. Harness code reads it as `requestIdOf(c)`. The id is opaque, and a request nothing stamped answers exactly as before.

- 56b0af0: A per-tenant store declared in `tenantStores` may say `kind: 'blob'`. `blobStores` stays accepted as the older spelling of the same declaration, and a binding named in both is refused, because both would be bound as `<BINDING>__<tenant>` on the serving script. A push still sends blobs in the manifest's `blobStores` and relational stores in `tenantStores`, so a control plane from before this change parses the same document it parses today.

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

- 6aaf822: The findings read pages (#2198).

  `listFindings` takes a `cursor` beside `limit` and walks `lastSeen` descending with `id` ascending as the tiebreak, so a team with more than 100 findings reaches the older ones. A read that sends neither is unchanged: the same 100 rows in the same order. `GET /findings` answers `{ entries, nextCursor }` (an added field), accepts `cursor`, and refuses a `limit` outside 1–500 or a cursor it did not mint with a 400 instead of reading it as "from the start".

  - contracts: `FINDINGS_LIMIT_DEFAULT`, `FINDINGS_LIMIT_MAX`, `findingCursorOf` and `parseFindingCursor`; `FindingFilter` gains `cursor`.
  - kernel: `listFindings` refuses a `limit` over `FINDINGS_LIMIT_MAX` (it accepted any positive number before; the HTTP route already stopped at 500).
  - contract-tests: the findings suite walks a tenant by cursor on both adapters.
  - kernel: `observeFinding` stores `first_seen` / `last_seen` in the canonical instant form (`toISOString`), the spelling a cursor is minted in, and refuses an `at` that is not an instant. Every in-repo writer already stamped that form.

- 2c75a0d: An entity can make its trash horizon a floor as well as a deadline: `trash: { permission, purgeAfterDays, purgeEarly: false }` (#2214). The kernel then refuses the entity's `trashed: 'purges'` operation, for every caller, on an entity that is not in the trash or was trashed less than `purgeAfterDays` ago. As with the other trash refusals, it checks the operation's declared key first, so a caller without the key gets `permission_denied` and a caller with it gets `not_found`. There is no opt-out. The platform's purge sweep works as before. The floor holds the purge operation, not the trash: an operation declared `trashed: 'admits'` that deletes the row can still remove a trashed entity at any time. A missing entity gets the same refusal as an active or a recently trashed one.

  `purgeEarly` is optional and defaults to `true`, which keeps today's behaviour: the purge operation is also the permanent delete a person uses to empty the trash at any time. `purgeEarly: false` without `purgeAfterDays` is refused when the model is emitted and when a module is registered. The emitted `model.json` carries `"purgeEarly": false` only when it is declared. A reader that does not know the key ignores it.

  `purgeCutoffOf` is no longer exported from the kernel's index. It was added after 0.144.0 for ticket0's purge handler and has not been in any release. That handler now relies on the kernel's refusal instead of comparing dates itself.

- 48e9503: A binding-shape drop now waits for the retirement to have finished in every install, not only for each install to have reconciled the retiring version (#2185).

  A reconcile that gave a retirement up (`retirementsLeftOpen`) used to write its receipt all the same, and its answer about retirements never reached the control plane, so the install read as done and the retirement was never run again. The reconcile now reports how many retirements it left open, and the directory records, beside the receipt, the version whose retirements finished in that scope. The gate judges an install whose retirements did not finish as still holding the keys its version retires, and the sweep counts it behind, so the next pass runs the retirement again.

  - contracts: `retiredKeysOf(shape)`, the keys a retirement takes back, reused by the kernel's reconcile and the gate. `Scope.retirementsFinishedVersionId`.
  - kernel: `HostAdmin.markScopeProvisioned` takes an optional `ReconcileOutcome` (`{ retirementsFinished }`) and writes both columns in one write. `PROVISIONED_VERSIONS_SQL` groups by (version, finished); `installReconciled` makes one install's group. An install whose retirements did not finish is behind. The sweep's window is shared between installs whose receipt is behind, which take most of it, and installs behind on their retirements alone, which are owed a quarter (at least one slot); a slot one class does not need goes to the other, so neither class starves the other. **A `reconcileScopeFn` that resolves `void` now means "not finished, ask again"**: it writes the receipt with no finished version, so every install it reconciles stays behind and is reconciled on every pass. A host running its own sweep should resolve `{ retirementsFinished }`.
  - adapters: a directory migration adds `scopes.retirements_finished_version_id` (nullable, no backfill: every existing install reconciles once more). The hosted `provisionScopeLocal` (adapter-cloudflare) counts `retirementsLeftOpen` whenever it reconciled shapes; a kill switch clears both columns.
  - vertical-host: `/internal/reconcile` answers the count adapter-cloudflare's host returns. A vertical needs **both** packages at this release to report it: an older `@substrat-run/adapter-cloudflare` counts nothing and an older `@substrat-run/vertical-host` answers nothing, and either way the platform counts the retirements of a version that retires a key as not finished. Push a version built on current releases of both before dropping a shape you retired.
  - control-plane-api: `reconcileOutcomeOf`, and the reconcile and provision routes record the outcome. A governed restore, and a kept copy restored forward, now clear the receipt (and the finished version with it), as a rewind already did: the data loaded may predate a reconcile, a finished retirement included, so the sweep reconciles the install again.

- 5554b23: **Behaviour change to a documented rule (#901): a kernel state move no longer moves an entity's version** (#2191). `ctx.archive`, `ctx.unarchive`, `ctx.trash` and `ctx.restore` change no field anyone read. They set only the kernel's own `_substrat_*_at` columns. So the version, which an operation's `If-Match` is compared against, now skips their four events. Before this, a client that read a row, moved it and then sent a guarded write got `412 precondition_failed` ("changed since you read it") although nothing had changed, and the move operations hand back no `ETag` it could have used instead. Now the tag it holds still matches. A real edit in between still refuses it.

  - Contracts exports `ENTITY_STATE_MOVE_TYPES`, the four move types, and the kernel's `entityVersionQuery` leaves them out. The query is now `ORDER BY id DESC LIMIT 1` over the existing `(entity_type, entity_id, id)` index, so it still walks the index and does not aggregate. Both adapters run the same SQL.
  - **Archive is not write-refused.** A trashed row is refused to every operation whose declared check names it except one that declares `trashed: 'admits'` or `'purges'` (a restore, a delete for good, the purge), and a guarded one of those still compares its `If-Match`. An archived row is refused to none: an edit sent with a tag read before someone archived the row is admitted, lands on the archived row, and the row stays archived.
  - Only these four. The other kernel-authored events about an entity (a link or relink, a grant top-up or retirement, a holder bound or unbound, an attachment added or removed) still move the version. Whether any of them is content is a separate decision.
  - A row whose only events are moves, such as one seeded without an event, has no version, as it had none before it was moved.
  - **At deploy:** the rule changes for a vertical when it is next pushed on a release carrying this. A client holding a tag it read from a row whose newest event was a move, or an idempotent replay recorded from such a call, gets one `412` on its next guarded write, re-reads and carries on. That is the safe direction: no write is admitted that the old rule would have refused for a content change.

  The concurrency docs (`concepts/api-design`, `concepts/scope-host`) state the rule.

- fac4f0a: `EntityDef.stamps` takes the updated pair, `updatedAt` and `updatedBy`, held true by the host on every row a call emits about (#2166).

  - A derived create writes all four stamps. A derived update writes the updated pair with every write it makes; one that sends nothing still writes nothing.
  - The host holds the pair on every row an operation, a consumer or an imported-event handler emits about. The row must carry that call's `ctx.now()` and principal, or the call fails `internal` and rolls back. **An authored handler on an entity that declares the pair, and forgets to stamp a row it emits about, now fails**: set `updated_at` and `updated_by` wherever you write the row. The host reads the emits, not the writes. An emit about a stamped row counts as a write to it, so a handler that only announces the row stamps it too. A write that emits only about another entity, such as the parent, is not checked. A deleted row is not checked. Neither are kernel writes (archive, trash, restore, links, attachments, grants), which leave the pair as it was, nor an emit rolled back inside `ctx.atomic`.
  - An entity that declares no updated stamp is never read, and a scope with no such entity pays nothing.
  - `defineEntities` also refuses a stamp kind named twice, and an updated stamp on a composite primary key, which no event can name.
  - The manifest gains `updatedStamps`, derived by `manifestEntities()`. It is optional and additive, and absent when no entity declares the pair, so existing manifests are unchanged.

### Patch Changes

- 3782c4c: `trashRefusalGapsOf` also names an operation that addresses a trashable entity by an input id under a check that is not on that entity — a scope-wide key, or another entity's — when its `concurrency: { over, idFrom }` says which entity the id names (#2161). Each gap now carries `via: 'check' | 'concurrency'`. `lint:model` prints the new kind as a warning, as it does the resolved-check kind. The host refuses neither on a trashed entity, so the handler must ask `ctx.entityState`, or the check should move onto the row.

  The ticket0 page says what the saved-reply trash does.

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

- f84eb3a: A declared HTTP surface for routes whose handlers are host code rather than operations (#2170). `defineRoutes` in `@substrat-run/contracts` declares each route's method, path, input and output in the shape an operation uses, with the same compile-time check that every `{var}` in a path names an input field, and `RouteImpl<typeof routes, Ctx>` is the handler map it requires: a route with no handler, a handler with no route, or a return the declared output would not accept is a compile error. `mountRoutes` in `@substrat-run/vertical-host` mounts the set under a base path that may carry parameters of its own. It resolves a per-request context first, so a caller with no session is refused before their input is read, then types the query string by the declared shape, refuses an input the declaration does not accept with a 400, and parses the handler's answer on the way out, so the response carries exactly the declared fields and a handler answering outside them is a 500 naming the route. `@substrat-run/model-emit`'s client config no longer requires an `entities` bag, so a route set with nothing stored of its own can have its browser client generated.

  The dashboard's findings routes are the first on it. They now live at `/api/teams/{teamId}/findings…` and answer for the team their URL names, not the team in the `sb_team` cookie. The cookie is shared by every tab, so a tab showing one team could read another team's findings after a second tab switched. A team the caller is not in is a 404 rather than their own team.

- e286f87: **Breaking:** `create` is now a derivable shape (#2157). After upgrading, `defineOperations` refuses at module load a create that matches it and declares neither `derive` nor `authored`, and the error names the operation and both remedies:

  - Declare `derive: 'create'` and delete the handler. `operationsFor` no longer asks for it and supplies the platform's.
  - Or keep the handler and declare `authored: '<what the derived create would get wrong here>'`.

  A create matches when it is served as `POST`, emits about the row by its id, answers with the entity's own `fields`, and every column of the row is filled by exactly one thing the model names:

  - the primary key, a minted ULID (so it must be a single string column);
  - the link column `<parent>_id`, from the id of the parent the check is narrowed to;
  - an input field, filling the column of its snake_case name, of the same type (string or number);
  - a declared stamp (below);
  - the column's default (`NULL` unless the table sets one), for a nullable column nothing else names: it is left out of the insert. An optional input the caller leaves out is written as `NULL`.

  The derived create checks the declared key first. With a parent, it answers `not_found` for a parent that does not exist and links the new row to the parent, so the parent's grants reach it. On an entity with a natural `key`, a row already holding that key is the answer, with no write and no event. Under a parent, that key must include the link column, or the create is not derivable. A replay answers on the write key alone, as a hand-written idempotent create does. An entity that declares `trash` or `archive` cannot pair a natural key with a derived create, because the replay would answer a row the kernel hides; that create is written by hand. Otherwise it inserts the row and emits the declared event once.

  **Behaviour change, derived `list`:** a derived page whose check is narrowed to a parent now answers `not_found` for a parent that does not exist, where it answered an empty page. The check still comes first, so a caller without the key is still `permission_denied`.

  What changes:

  - `@substrat-run/contracts`:
    - `EntityDef.stamps`, `{ column: 'createdAt' | 'createdBy' }`, names the columns a derived create fills from the call: `ctx.now()` or the calling principal. A derived update refuses a body field that writes a stamped column. Only the created pair exists, because a row is inserted once and the declaration stays true of it. An updated pair waits for the host to hold it on every write, authored ones included.
    - `defineEntities` refuses a stamp on a column that is not a field, on the primary key, or on a column that is not a string. Stamps add no migration.
    - `emitModel` renders `stamps` into `model.json`. `DERIVED_KINDS` gains `'create'`, and the plan types gain `DerivedParent` and `DerivedStamp`.
    - `emittedModel`, the schema a reader such as the control plane parses a pushed `model.json` with, is forward-compatible. A `derive` kind, a stamp kind or an extra key on a handler entry that a newer emitter wrote is carried rather than refused. Before, a closed list refused every model whose emitter was newer than the reader, so a vertical's push was a 400 until the control plane was redeployed. What the reader holds is typed `IngressModel`. `emitModel` and the `EmittedModel` type still allow only the kinds this release knows, and `defineOperations` still refuses an unknown kind at load.
  - `@substrat-run/kernel`: the derived create, with its stamps, and the parent-existence check on a derived list.
  - `@substrat-run/contract-tests`: `derivedHandlersContractSuite` covers both on both adapters.

  Nothing derives a hook around a handler: an operation that needs one more step than its shape stays authored.

- f6d671b: **Archive and trash operations are derived handlers (#119).** An entity that declares `archive: { permission }` or `trash: { permission }` no longer needs a hand-written handler for its moves or its bin. Declare the operation with `derive` and the platform writes it:

  - `derive: 'archive'` / `'unarchive'` / `'trash'` / `'restore'`: a `POST` whose input is the id alone, checked on that row (`permission: { key, entity, idFrom }`) under the key the entity declares for the move: its archive key for archive and unarchive, its trash key for trash and restore. It answers the new `entityStateOutput` schema (`{ id, state }`) and declares no `emits`, because the kernel announces the move. A `restore` declares `trashed: 'admits'`, and the other three must not.
  - `derive: 'trashed'`: the bin. A `GET` page (`paged.over`) of an entity that declares `trash`, answering its `fields`. It declares `narrows` checking exactly the trash key and no leading check, because `ctx.pageTrashed` checks the key on every row. Optional inputs are declared filters.
  - A derived `list` over an entity that declares `archive` may take one optional `view: z.enum(['active', 'archived'])` input, passed to `ctx.page`. Without it the page is the active rows.

  `@substrat-run/contracts` exports `entityStateOutput`, and `DERIVED_KINDS` grows to nine. `@substrat-run/kernel` writes the five new handlers through the existing verbs, adding no `ctx` surface. `@substrat-run/contract-tests`' derived-handler suite holds them on both adapters.

  **Compatibility.** `defineOperations` already refuses, at module load, an operation of a derivable shape that declares neither `derive` nor `authored` (#1773). The new shapes join that check. An operation that matches one exactly, including answering `entityStateOutput` itself, must now declare it. The error names the operation and the shapes it matches, for example `derivable from the model as \`archive\` or \`unarchive\``. Archive and unarchive declare the same shape, so the error offers both, and `derive`says which move it is. The widened`list`shape is gated the same way: a hand-written page over an entity that declares`archive`, whose only input beyond the declared filters is an optional `view: z.enum(['active', 'archived'])`, was not derivable before and is now refused as derivable as `list`.

  The one-word migration: add `derive: 'archive'` (or the move it is) to the declaration, delete its handler, and use `entityStateOutput` as its output. For such a page, add `derive: 'list'` and delete its handler. Or, to keep the handler, declare `authored: '<why>'`. An operation answering its own `{ id, state }` schema is not matched, and is unaffected.

## 0.143.0

### Minor Changes

- e55e06c: **Breaking:** an operation whose handler the model describes completely must say who writes that handler (#1773). After upgrading, `defineOperations` refuses at module load any operation of a derivable shape that declares neither, and the error names the operation, the shape and the remedy:

  - Declare `derive: '<shape>'` and delete the handler. `operationsFor` no longer asks for it and supplies the platform's.
  - Or keep the handler and declare `authored: '<what the derived handler would get wrong here>'`.

  The derivable shapes, each matched exactly:

  - `get` is served as `GET`, its input is the id alone, its output is the entity's own `fields`, and it emits nothing.
  - `list` is a `paged.over` page of the entity's own `fields`, served as `GET` and emitting nothing. Every input is a declared `filterable` column of the same type. A check narrowed to a parent scopes the page through the link to that parent: the `<parent>_id` column, named by an `idFrom` of `<parent>Id`.
  - `update` is a `PATCH` narrowed to the row, with `concurrency` over it, emitting about it and answering with its `fields`. Absent fields are left alone and `null` clears.
  - `delete` is a `DELETE` narrowed to the row, emitting about it and answering `{ id, deleted }`, on an entity that no other entity declares as parent.

  What changes:

  - `@substrat-run/contracts` adds `derive` and `authored` to an operation declaration. They are mutually exclusive, in the type and at load. It exports `derivationOf(declaration, entities)`, which says what shape an operation could be derived as, and the `DerivedKind` type. `defineOperations` also refuses a `derive` that does not match its shape (naming the clause that fails), a blank `authored`, and an `authored` on an operation nothing could derive. `emitModel(entities, { operations })` renders a `handlers` map into `model.json`, so a handler changing hands, or an exception and its reason, shows in the reviewed diff.
  - `@substrat-run/kernel`: `operationsFor` leaves derived operations out of the handler map it requires, and handing one a handler is a compile error. A handler that arrives for one through a cast is refused at load. A derived handler checks the declared key first, reads and writes only the entity's declared columns through `ctx.sql`, answers `not_found` for a missing row, and emits the declared event once per write. An update that sends no fields writes nothing and emits nothing.
  - `@substrat-run/contract-tests` exports `derivedHandlersContractSuite`. Both adapters run it.
  - The engines declare no derivable operation, so they are unchanged apart from passing their operations to `emitModel`. The `create-substrat` template's `AGENTS.md` documents the rule.

  A later release that learns a new derivable shape (`create` is next) will refuse operations that pass today. That is deliberate: each one gets the same choice.

- 7eb1b3c: **Breaking:** the kernel no longer exports the live-socket close codes or the socket cap (part of #1978).

  - `LIVE_CLOSE` is now defined in `@substrat-run/contracts`, and in its zero-import `./wire-headers` subpath beside `LIVE_MODE_HEADER` and `LiveRefusal`. A browser bundle can import the close codes without the rest of the package. The kernel no longer exports it; import it from `@substrat-run/contracts` instead.
  - `LIVE_SOCKETS_PER_PRINCIPAL` is the hosted adapter's own limit, and now lives in `@substrat-run/adapter-cloudflare`. The kernel no longer exports it. The limit is unchanged: 8 sockets per principal per scope.
  - ticket0's desk app reads the close code from `@substrat-run/contracts/wire-headers` instead of keeping its own copy of `4429`.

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

- 6c44d57: The control plane refuses to supply a scope sweeper to a bundle that registers no scope host for it (#1646).

  The platform's sweeper runs the host a vertical's `mountPlatformSurface` registers. A bundle built on a `@substrat-run/vertical-host` from before that registration, or one that never mounts `mountPlatformSurface`, registers no host and never fills the sweeper's list of scopes. Its schedules would never run, and nothing would log an error. `substrat push` already refused this when it could find the installed vertical-host. The push route now refuses it too (422), so the check also covers a push with `--allow-unswept-schedules`, a vertical-host the CLI could not resolve, and a push from an older CLI. The fix is to update `@substrat-run/vertical-host`, or to export your own `defineScopeSweeperDO` class bound as a store. Promote, re-serve and rollback still reuse the decision recorded at push, so none of them can refuse.

  New exports: `PLATFORM_SWEEP_HOST_KEY` (contracts) and `SCOPE_SWEEP_HOST_KEY` (vertical-host), the global registry key. A test holds them equal. Removed from vertical-host's package entry: `registeredScopeSweepHost`, the read half, which only the platform's own sweeper calls. A vertical that read the slot would have carried the key without registering a host.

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

## 0.141.0

### Minor Changes

- 48be1e6: Add a separate `attachments: 'read'` capability mint field for attachment list, open and search. Existing operation allowlists retain their meaning. Existing capability rows read the nullable attachment opt-in as absent after the additive spine upgrade; no rows are backfilled. Attachment reads still check the target's read key as the capability.
- 51bb25b: Refuse PATCH operations with required body fields or Zod defaults unless the declaration gives a nonempty `patchException` reason. The check also applies when a composed engine operation is bound to PATCH. A downstream vertical can make the body fields optional without defaults, route a full replacement as PUT, or declare and review a reasoned exception.

## 0.140.0

### Minor Changes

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

- 72f8e92: The replay lever (`HostAdmin.moveImportCursor`) no longer loses an outcome row without a trace (#2114). Its outcome rows now go through `recordAuditOutcome` in both adapters, as the kill switches' do.

  - **A failed move whose `failed` row cannot be written:** the caller still gets the move's own error, and the missing row is logged as `audit-outcome-unrecorded` (flow `import-cursor`) with the replay id. Before, the write error was discarded silently.
  - **An applied move whose `applied` row cannot be written:** the answer is the move, with a new optional `auditWarning` on `ImportCursorMoved`. Before, the call threw after the watermark had already moved.

  The lever's admin-log rows now carry `operationId` (the same value as `replayId`), and `moveImportCursor` joins `AUDITED_CHANGE_ACTIONS`, so the scheduled settle closes an intent left without an outcome as `unknown`, with an ops-failure row for the staff digest. A lever row written before this release has no `operationId` and is passed over, as any such row is.

- 100b47c: A vertical can declare where its scope lifecycle is held: `"lifecycle": "router"` in package.json's `substrat` block. A vertical built on `@substrat-run/vertical-host` leaves it out and keeps receiving each scope's lifecycle at `/internal/lifecycle`. A deployment that serves its own `/internal/*` surface and does no work a request did not start declares `router`: the router's refusal of a held scope's requests is then the whole hold, and the platform delivers that vertical's scopes no lifecycle and does not ask them for a tenant record.

  `substrat push` carries the field in the deploy manifest (`lifecycleHold` in contracts), the control plane stores it on the vertical's registry row beside `sendsEmail` and refreshes it on every push, and the lifecycle delivery's targets leave those scopes out. The auth-server declares it. Before this, every lifecycle delivery to it answered 501, and since the heal began asking every served scope for its tenant record, each pass wrote an ops failure for each of its scopes.

- d42bb2b: A vertical can now send email as a tenant's own address, not only as the platform's (#2098). The email relay accepts an optional `from`. Without one, nothing changes: the message goes out from the platform's sender. With one, the relay sends through the tenant's live connection whose mail sender may send as that address, and only when the platform has proven which vertical is calling. An address no connection covers is refused by name. The relay never falls back to the platform's sender, and two connections claiming one address are refused rather than chosen between.

  `@substrat-run/kernel`: `MailSender` is the interface a connector implements to send as the tenant. `senders(host, connection)` answers which addresses the connection may send as, and `send(host, connection, mail)` sends one `OutboundMail`. No connector implements it yet; Microsoft 365 is the first planned (#2100).

  `@substrat-run/contracts`: `emailRelayRequest` gains `from` and `attachments` (attachment ids, at most `EMAIL_RELAY_MAX_ATTACHMENTS`). Attachments ride only with `from`. They are read from the sending scope as the tenant's connection, so a file can go out only when that connection was granted read on the attachment's target.

  `@substrat-run/adapter-email`: `EmailMessage.attachments` carries files as bytes (`{ filename, contentType, content }`), which `CloudflareEmailTransport` sends, or by id (`{ attachmentId }`), which only `PlatformRelayEmailTransport` carries. The relay transport's new `sender: 'from'` option asks the relay to send as the message's `from.email`. The default, `'platform'`, ignores that address as before, so existing callers that fill `from` with a placeholder keep working.

- e5bd928: Connectors can now finish their own credential on the platform side, and serve a public certificate (#2100).

  `@substrat-run/control-plane-api`: a `ConnectionInspector` may declare `prepareCandidate(candidate, previous)`. The connection upsert runs it before the connect-time probe, so the probe checks exactly what gets stored, and on a rotation it receives the live connection's secret. A provider can therefore generate part of a credential where it is sealed (the Microsoft 365 connector generates a per-connection keypair there) and keep it when someone edits the other fields. An expiry it returns lands on the connection unless the caller named one, and `null` clears the one the connection held (the Microsoft 365 connector returns it when a certificate is replaced by a client secret). The relay looks the preparation up per provider before it opens the live credential, so a provider without one rotates even when the old secret no longer opens. The upsert now looks up the live connection before probing rather than after, with no change in behaviour for providers that declare no preparation. A new `GET /tenants/:t/connections/:id/certificate` route serves the public certificate a connection signs in with, through the inspector's new `certificate`, and answers 404 when the connection has none.

  `@substrat-run/contracts`: `connectionCertificate` gives that route's shape: `pem`, the `thumbprint` as the provider's own console shows it, and `notAfter`.

  `@substrat-run/kernel`: `HostAdmin.updateConnectionSecret` takes `null` for `expiresAt`, which clears the connection's expiry. Omitting it still keeps the current one. Both adapters implement it, and the contract suite holds them to it.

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

- a1f40e5: Tenant admins can choose the target scope for a calling app's peer calls when their tenant runs multiple instances of one vertical. The directory keeps the choice per caller scope and target vertical; both synchronous and queued calls resolve through it at execution. A suspended target resumes when restored; an archived or deleted target requires a new choice. A foreign scope cannot become a target. The dashboard offers the picker and the console shows existing choices.
- 0e3d406: - kernel: `checkedWithin(entity, permission)` narrows a live read to one root, gated by the subscriber's own check on that root rather than on each row. The check runs at the handshake (`403`, `x-substrat-live: forbidden`) and again on every pass that has something beneath the root to announce. A withdrawn grant, or a root moved out of the grant's reach, closes the socket before anything is sent. Frames are bare nudges, as for `vouchedWithin`. Use it whenever there is a grant to check; `vouchedWithin` stays for a subscriber with none.
  - adapter-cloudflare: the scope's fan-out honours `checkedWithin`, asking each socket's gate at most once per pass and only when a row beneath its root is about to be announced.
  - kernel: `subscribe` takes `expiresAt`, the instant the caller's credential ends. The scope refuses a handshake past it and closes the socket (`1008`) on its first pass past it, before sending anything, or at its own alarm on a scope nobody writes to. An expired socket never counts against a principal's socket limit. One principal may hold `LIVE_SOCKETS_PER_PRINCIPAL` (8) sockets on a scope; the next is closed `LIVE_CLOSE.tooMany` (`4429`), which a client should read as "poll". A `checkedWithin` gate is asked once per principal and root per pass, however many sockets share it.
  - oidc-rp: `verifySessionEnvelope` returns a session's user and its expiry.
  - vertical-auth: `AuthSubject.expiresAt` carries a session cookie's or a bearer's `exp`.
  - contracts: `LiveRefusal` gains `'forbidden'`.
  - ticket0: the portal's conversation view keeps itself current. A staff reply now shows up without a reload, pushed over `GET /api/conversations/:id/live` where the desk can push, and polled every 10s where it cannot. A live socket now closes when the session that opened it ends, and signing out ends every feed the page holds.
- fed1f3c: `relayCaller` and `RELAY_CALLER_HEADER`: who is calling the control plane's relay, as the platform knows it. The egress worker now forwards a deployed vertical's relay calls into the control plane's `RelayGateway` entrypoint with the tenant, scope and vertical the router dispatched, and the email, connection, connect-url and connect-link relays refuse a proven caller that names any scope but its own. Before this, the relay's authentication established that a platform script was calling but not which vertical, so the scope in the request body was taken on the caller's word. Calls that cannot carry a caller yet still pass, until `RELAY_REQUIRE_CALLER` is turned on.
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

## 0.139.0

### Minor Changes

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

## 0.138.0

### Minor Changes

- d08b9b1: A declared lifecycle can now be counted on a clock. `readOperationSeries` answers how many calls made each lifecycle move per time bucket, such as how many orders were closed in each half hour, from the outbox with no new write path. A call that emitted several events about one record counts once.

  The dashboard picks the moves from the running version's declared lifecycles. It keeps an operation only when every place the declaration names it is an edge into the same state. Such an operation's calls are always that move, so the count is exact; an operation that is also merely allowed somewhere is left out.

  The read covers at most seven days and answers in one aggregate statement over the outbox's primary key, with no new index. It is exposed as the `operationSeries` platform read, through the vertical's new `/internal/operation-series` route and the control plane's `operation-series` route, and logged like every other scope read with the window and entity types only. A vertical serves the read once it is pushed on this release. `ulidFloor` joins `ulidCeiling` in the kernel.

- f33b1c3: The peer kill switch (`revokeFromPeer`) is now kept like the schedule kill switch: recorded outside the scope, put back by every carry, held through a point-in-time rewind, and able to switch off a peer whose only authority is tenant-wide.

  **The switch is recorded in the directory.** `revokeFromPeer` and `restoreToPeer` write the directory's record of the peer's position before the scope moves, as `revokeFromSystem` does, in a new `_substrat_peer_switches` table. The record is backfilled once from the admin log, so peers switched off before this release are recorded too. A move that returns nothing to switch takes it back.

  **Every carry puts it back.** `HostAdmin.reassertSystemSwitches` now re-asserts the recorded-off peers after the modules. It is audited as `reassertPeerSwitch`, and each entry in its answer names `vertical` instead of `moduleId`. A hosted provision, reconcile or restore also carries the peers (`switchedOffPeers`, `tenantHeldPeers`), so the deployment switches them back off in the same unit that seats their grants again. A deployment built before this ignores those fields, and the re-assert after the call switches the peers off instead. `HostAdmin.peerSwitchCarry` is the platform's read for this.

  **A rewind holds a switched-off peer.** A point-in-time rewind to before a peer was switched off used to bring the peer's grants back with no switch, so it was admitted again. The rewind now holds the scope's off peers beside its off modules. Every peer entry checks the hold after the scope's own state and is pinned to the scope instance it read: an invoke through `getVerticalScope`, a delivery, `peerCovers`, and a producer's export read for that consumer. While a peer is held, an invoke is refused with `forbidden`, a delivery pauses its edge, and the coverage and export reads answer that the peer holds nothing. The hold ends when the switch moves again on the rewound scope: an operator's ON, or the next reconcile's re-assert. A door now also checks the hold for a subject the scope reports as `ungranted`, because a subject with only tenant-wide authority comes back from a rewind with no row on the scope. The scope refuses a peer call that carries no pin, as it already did for a module call.

  **A peer with only tenant-wide authority can be switched off.** `revokeFromPeer` used to answer `not_found` when the scope held no grant for the peer. Now the switch asks the directory whether the tenant holds a live tenant-wide `vertical:` grant. If it does, OFF writes the scope's switch, and `restoreToPeer` takes it back. For a hosted scope, the platform sends `tenantHeld` with `/internal/peer-switch`, and `peerSwitchLocal` takes it as `opts.tenantHeld`. A deployment built before this ignores the field and answers `not_found`, as before.

  **Two overlapping switch calls end where the newer one put them.** A switch call writes the directory's record, then moves the scope, and the two steps are not one unit. So two calls on the same module or peer could interleave and leave the record saying one position while the scope held the other. A later restore then put the scope back on the record's position, against the operator's newer call. Each call's operation id now fences both steps. The directory refuses a record write from a call older than the one it holds. The scope keeps the newest call it applied per subject, in a new `_substrat_switch_fences` table, and refuses an older move: the answer carries `superseded: true` and nothing is written. The operator's call then fails with `conflict`, and the record and the scope agree on the newer call. Re-asserts and in-unit carries move under the fence of the call the record holds (`switchFences` on the carry routes, `fence` on `/internal/system-switch` and `/internal/peer-switch`), so a scope a newer call has moved stays as that call put it. Before a switch call records or moves anything on a hosted scope, the platform asks the deployment serving it whether it honours the fence (`GET /internal/switch-fence`, behind the platform secret; `VerticalClient.switchFence`; `fenceSupported` on both switch delegations; a host advertises it with `switchFenced`). A deployment built before this answers 404, and the call fails with `precondition_failed` (redeploy the vertical) with nothing recorded and nothing moved. A move must still be answered `fenced: true`, and for a tenant-held module's OFF `deniesTenantGrants`. If one is not (the deployment rolled back between the check and the move), the call fails with `precondition_failed`, and nothing is put back: an unfenced move to undo it could undo a newer call's switch. A re-assert against an older deployment fails, so a reconcile records no receipt for that scope until it is redeployed. An ON now always writes the directory's record, even for a subject that was never switched off, so its fence is never behind the scope's. The record write is also a write-ahead intent: in the same directory transaction, it marks the subject owed a re-assert and clears the scope's reconcile receipt. The mark is cleared only when the scope confirms the move under that call's fence, and the receipt is not written while any mark remains on the scope. So a move that throws (it is retried once), loses its answer, or is followed by a directory failure leaves the mark in place. The sweep then reconciles the scope, and its re-assert sends a fenced move to the record's position for every owed subject, in either direction, even one that already reads that position. Otherwise a record of ON still never turns anything on. Each switched scope costs one extra reconcile on the next sweep.

  **Kernel API.** The record functions take the switch's kind (`'system'` or `'peer'`), and the module-only names are gone: `recordSwitchedOff` and `recordSwitchedOn` (were `recordSystemSwitchedOff` and `recordSystemSwitchedOn`), `restoreSwitchRecord`, `switchRecordsOf`, `switchedOffOf`, `tenantHoldsGrant`, `switchesTableExists`, `dumpCarriesSwitches` and `forgetSwitchesOf`. `moveSwitch` moves either kind, and `switchRecordedOff` takes `verticals` and `tenantHeldVerticals`. `switchedOffInUnit` also accepts a peer's entry. `SWITCH_FENCES_DDL`, `SWITCH_OWED_DDL`, `switchFencesOf`, `switchRecordStatesOf` (each row's position and fence in one read, which every move to the record uses), `recordWriteSuperseded`, `switchSupersededMessage`, `markSwitchOwed`, `switchesOwedOf`, `clearSwitchOwed`, `scopeOwesSwitch` and `reassertOnRow` are new; a switch outcome may carry `superseded` and `fenced`; and `moveSwitch` / `switchSubjectGrants` take a `fence`.

- bc6cc57: Requests are rate limited per credential and per client address, within one app install (#130).

  The router counts every request to a hosted vertical before dispatching it. Over a budget, the answer is a `429` `application/problem+json` with `code: "rate_limited"`, `retryAfter`, and the `Retry-After`, `RateLimit` and `RateLimit-Policy` headers. Every key begins with the install's tenant and scope, so one tenant's traffic never draws on another's budget. A credential is a bearer token, else a session cookie, else the client address, and it is only ever kept as a truncated SHA-256 digest. A limiter that fails lets the request through and logs a line. A refusal carries a refusal-only CORS policy (the requesting origin reflected, with credentials, and the rate-limit headers exposed) so a cross-origin page can read it, and a preflight is never counted. The client address is counted first, and a request it refuses is never counted against a credential.

  - **contracts**: `rate-limit.ts`. It holds the `RateLimiter` seam (the shape of Cloudflare's rate-limit binding), `DEFAULT_RATE_LIMITS` (1200 a minute per credential, 6000 per address), `parseRateLimits`, `rateLimitKey`, `isSessionCookie`, `evaluateRateLimits` (the one decision both hosts make: the refusal to answer, the `RateLimit-Policy` value, and the fields of a fail-open log line), and the header names with `RATE_LIMIT_EXPOSED_HEADERS`. `rate_limited` joins `DOCUMENTED_ERROR_CODES`, so every operation in an emitted OpenAPI document now lists a `429` (`RateLimited`) together with its headers.
  - **vertical-host**: `rateLimit({ nodeOf, clientIp, limits, limiters })`, the same check as Hono middleware for a node host with no router in front. It counts with `memoryRateLimiter` by default, so its budgets hold within one process; that counter holds at most `MEMORY_RATE_LIMITER_MAX_KEYS` (50 000) windows, sweeping expired ones and then evicting the oldest.

- 921dfa3: Every `HostAdmin` refusal now carries its error code from the place it is thrown (#113), and the control plane no longer guesses a code from the message. The last fourteen message patterns in `control-plane-api`'s `mapError` are gone, so an untyped throw is always the generic 500.

  - Typed on both adapters: unknown tenant (`not_found`), tenant, org and scope slug already taken, an illegal scope transition, provisioning under an unknown or non-active tenant, an identity pool or vertical re-registered differently, a promotion that needs its permission or migration change acknowledged (`conflict`), an unknown table in the introspection read (`not_found`), the SQL console's read-only refusals (`validation_failed`, from the kernel's gate), and the scope-access gate (`conflict` for a tenant or scope that is not active, `not_found` for a scope with no tenant record). The sentences are unchanged.
  - Refusals the control plane used to answer with the generic 500 now answer their own code. These are: `setTenantStatus(…, 'reaped')` (`validation_failed`); reaping a tenant that is not deleting, or a scope that is not archived or still resolves a hostname; a hostname bound elsewhere; linking into an unregistered or foreign pool; a scope that is not migratable; and reading a reaped scope (all `conflict`). Deleting a primary as a snapshot, and enumerating tenants of a tenant-bound pool, are `forbidden`. An unknown hostname, org, identity pool or system-door module is `not_found`.
  - A refusal raised inside a Durable Object reaches the coordinator with its code. `ControlPlaneDO.reply` and the ScopeDO's `introspectTableReply`, `introspectQueryReply` and `applyProjectionReply` answer a failure as data, and the coordinator rethrows it typed. The original methods still throw, for a coordinator from before this change. The scope-gate and transition refusal records now carry a code on every refusal except a failed migration.
  - **Status changes on a vertical's own surface.** The control plane's statuses do not change. A scope-gate refusal (a tenant or scope that is not active, a scope with no tenant record) now carries a `reason` (`SCOPE_GATE_REASONS`: `scope_not_active`, `scope_unrecorded`). The control plane still answers it as itself (`409` / `404`, naming the status, now with that `reason`). A vertical answers it the way the router answers a hostname with no serving scope, whatever a vertical-supplied mapper decides: `404 not_found`, detail `NO_APPLICATION_DETAIL` ("No application is configured for this hostname."). Before, it was the caller's `400`, or whatever the vertical's own `onError` picked. A request that races a suspension can no longer be told apart from one the router refused. A CP-less vertical's delegated table read answers `404` for an unknown table, where it answered `400`, and the control plane relays that `404`. `vertical-host` drops its `applyProjection refused` pattern, now that the refusal arrives typed. `not_found` may now carry a `reason` extension, as `conflict` and `forbidden` already do.

## 0.137.0

### Minor Changes

- 7559e1a: The field-coverage walk is now switched on by the router, per request, instead of by a setting on each vertical (#1923).

  - The router gains an optional `FIELD_COVERAGE_SAMPLE_RATE`, a decimal in `(0, 1]` (`0.01` is one request in a hundred). It is off when absent or set to anything else, including a value above one. On a request inside the sample, the router mints a dispatch id, sends it as `x-substrat-field-coverage` beside its signed assertion, and writes it on its own request line. Changing the rate, or turning it off, never needs a vertical to be pushed again.
  - The stamp honours that header only when its value is a dispatch id and the request's router assertion verifies. A request that did not come through the router, or whose signature is wrong, is never walked. The invocation line carries the id as `fieldCoverageId` beside `outputFields`. `fieldCoverageArmed(request)` answers whether a request is armed, and the operation routes and the MCP door both read it.
  - `FIELD_COVERAGE_BINDING` is removed from `@substrat-run/contracts`. Nothing set it. `FIELD_COVERAGE_HEADER` and `FIELD_COVERAGE_ID_FIELD` replace it.
  - `tallyFieldCoverage` in `@substrat-run/control-plane-api` is the one way to read the reports. It counts per operation and field for one tenant and one app, and only reports whose dispatch id the router's own line names for that tenant and app, once each. It refuses malformed or oversized reports and keeps nothing per request.
  - Log reads (tenant logs, service logs and request records) no longer return a line's `outputFields` or `fieldCoverageId`.
  - The platform's own worker script names are reserved (`PLATFORM_SCRIPT_NAMES`). A vertical slug that would deploy under one, such as `substrat/router`, is refused when it is registered and when it is deployed. `verticalScriptStem` is the one place a slug becomes a script name.

  A vertical's operations are walked only after it upgrades and pushes again, since the walk runs in its bundled `vertical-host`. The platform's entry carries the new stamp on the next platform deploy.

- 21055d5: A manifest-declared guard that refuses an operation is now recorded, beside refused lifecycle moves (#1745).

  When a guard predicate the kernel runs before an operation throws a `conflict`, both adapters write a row of kind `guard` to the scope's refusal log after the rollback, the way a refused transition is recorded. The row holds the predicate's name, the operation, the problem's `reason`, the record when the predicate named it, the actor and the call. It holds no state, and never the error's message, the operation's input or the guard's config. Any other throw from a predicate, and a guard whose predicate no module contributes, still blocks the operation and records nothing. A guard a vertical composes into its own operation is not recorded.

  A refusal row now keeps only the model's own vocabulary. A transition's from-state is recorded only when the lifecycle declares it, and as `undeclared` otherwise, never as whatever the record's status column held. A reason is recorded only when it is a code, and as `unrecognized` otherwise. A record's type is recorded only when it is spelled as an entity type, and as `undeclared` otherwise; its id is kept.

  - **contracts**: `problemReason`, the snake_case grammar every problem code is written in (at most `PROBLEM_REASON_MAX`, 64), `UNRECOGNIZED_REFUSAL_REASON`, `UNDECLARED_STATE`, and `refusalEntityType` / `UNDECLARED_ENTITY_TYPE` / `REFUSAL_ENTITY_TYPE_MAX`. `assertTransition` carries a declared `from` or `UNDECLARED_STATE`. `refusalRecord.fromState` is now nullable (null on a guard row), and the record gains `guard`. `refusalFilter` takes an optional `kind`. New `nameRefusedRecord(err, { entityType, entityId })` and `refusedRecordOf(err)`, which let a predicate name the record its refusal is about.
  - **kernel**: `markGuardRefusal`, `refusalOf`, the `RefusedGuard` type, and `REFUSALS_REBUILD` / `refusalsAdmitGuards`. `refusalInsert` accepts a guard refusal and now writes the `reason` column for both kinds. `readLifecycleFlow`'s `refused` counts transition rows only.
  - **adapters**: `_substrat_refusals` gains `guard` and `reason`, and `from_state` drops its NOT NULL. A scope that holds the old table rebuilds it on its next wake, in one transaction, keeping every row and the index. `listRefusals` reads both kinds.
  - **engine-protocol**: `requireSigned` and `requireCountersigned` name the record on their `protocol_required` refusal, so a `protocol/all-signed` guard refusal counts against it.

- fcb587d: A control-plane-less scope host now checks the (tenant, scope) pair against the scope's own record (#2016). Until now the router's pair was trusted as asserted, and a mismatched pair was refused only because grants are keyed by tenant.

  - Every door into a scope holds the pair to the tenant the scope was provisioned for (its `provisioned_for` receipt, #1738): invoke, attachments, the system, capability, peer and connector doors, jobs, the retry driver and the operator reads. A scope of another tenant is refused with K-3's `not_found` ("unknown scope for tenant"), before any guard, handler or store lookup runs. The check rides the one Durable Object call the CP-less lifecycle gate already made (`ScopeDO.admission`), so a door costs no extra round-trip.
  - The sweeper's schedule and freshness entry points (`runDueSchedules`, `checkFreshness`) hold the pair too, before any grant, cadence row or run is read or written: a roster entry carries a stored tenant, which can be stale.
  - A scope provisioned before the receipt existed is judged by its role rows, as the served-here gate already did. A scope that holds neither (a load from a world that keeps its roles elsewhere, before its repair) has nothing to hold the pair against: it is admitted, and each admission writes a `tenant-unrecorded` warn line (ids only), so a scope that has not converged is visible.
  - The receipt is back-filled only from the platform's word: a provision, a reconcile (every push runs one against the scopes behind it), a restore's repair, or a lifecycle delivery that now names the tenant (`/internal/lifecycle` takes an optional `tenantId`; `VerticalClient.setLifecycle` sends it). A scope's first receipt is written only where its role rows agree: a projection or delivery for a tenant the role rows contradict is refused (409) and pins nothing. A delivery records the tenant of a scope with no role rows only when it holds state (applied migrations, scope tuples, events or schedule state), never in a DO nothing provisioned. A request's tenant is never recorded.
  - The heal converges every served scope, primaries and copies alike: a lifecycle delivery's answer now says whether the scope holds a tenant record (`LifecycleDelivery.tenantRecorded`, absent from an older deployment), the control plane keeps it beside the delivery receipt, and each heal pass asks up to `TENANT_UNRECORDED_PER_PASS` (50) served scopes that have not answered yes, least recently asked first (the ask is noted whatever comes of it, so a deployment that never answers rotates behind the rest), until each does.
  - A load keeps the store's own receipt and never the dump's, so a restore no longer leaves a window with none. `/internal/restore` and `/internal/snapshot` pass the tenant through (`restoreScopeLocal`'s `tenantId`, `snapshotScopeLocal`'s third argument): the copy records it as its own, a store provisioned for another tenant refuses the load, and a snapshot of another tenant's scope is refused before anything is copied. A platform that sends no tenant gets the old behaviour.

### Patch Changes

- 1c411fc: A point-in-time rewind to before a schedule kill switch was pulled now keeps the module off for its job runs too, not only its schedules.

  The hosted adapter's system door (`getSystemScope`) is where a module's own authority enters a scope: a schedule's fire, a resumable job run's `pass.scope()`, and a module's attachment open all go through it. The door now does the check a schedule pass already did. It reads the module's state from the scope, and for a module that is on, it then reads the rewind hold. A module the hold keeps off is refused with `forbidden`.

  A job pass can run for a long time after it opens the door, so each call through the door is pinned to the scope instance the door checked. A rewind always restarts the scope. A call that lands on a different instance is refused before anything opens, then checked again and retried. If the scope keeps restarting, the call fails closed with `unavailable` after a bounded number of checks. The scope also refuses any call that acts as a module without passing the door. Under a rolling deploy, that can briefly refuse a worker still running the previous version.

  A held module and a scope that keeps restarting both mean "not now": nothing ran. The host's door marks each of these refusals with the job pass whose call produced it, and the job driver defers a pass only on a refusal marked for that same pass. The mark is consumed as it is taken. The driver never defers on an error's shape, since any step or operation can throw the same public reason (`system_door_wait`, the kernel's `SYSTEM_DOOR_WAIT`, which `unavailable` can now carry as well as `forbidden`). A refusal kept by a handler and thrown again on a later pass counts as an ordinary failure. A deferred run keeps its attempts and its last error, and is due again after `JOB_DEFER_MS` (one minute). That wait is not an attempt and has no backoff. `JobDriveReport` gains a `deferred` count.

  The job driver now takes due runs in the order they became due (`JOB_RUN_DUE_AT`, which is `next_attempt_at`, or the start time when there is none, then id), on both adapters, backed by a new `_substrat_job_runs_due_at` index. Before, it took them by age, so an older run that kept waiting (a deferral or a retry backoff) headed every drive and could take the turn of a run that had been due longer. Each drive now picks its runs from one snapshot: the keys of the due runs, read in a single query (the store port's `due` becomes `dueKeys`). It then reads each run again just before running it, and skips one that is no longer running or no longer due. Within one drive a run is never taken twice and never skipped by paging. A run that moves, or becomes due, after the snapshot is left for the next drive. The re-read reserves nothing, so two drives overlapping on one scope can still run the same run; one driver per scope at a time remains the stated bound.

  The scope answers a call pinned to the wrong instance with a dedicated `systemDoorMoved` field, never with an error, so an operation's own error is never mistaken for one, whatever its text.

## 0.136.0

### Minor Changes

- fb1f624: Attachments work on a hosted vertical with nothing to wire. When any module declares `attachmentTargets`, `substrat push` now declares the attachment blob store itself (`ATTACHMENT_BLOB_BINDING`, `ATTACHMENTS`), so the platform mints and binds a bucket for every installed tenant; and `CloudflareScopeHost` resolves the bucket for the tenant it is serving on its own, with `attachmentBuckets` left only as an override. Before this, no deployed vertical could upload an attachment. Re-push a vertical that declares attachment targets to get its buckets.

  The push refuses `ATTACHMENTS` declared as a per-tenant relational store, or taken by one of the vertical's own bindings. `blobStoreBindingName` and `tenantStoreBindingName` now refuse a tenant id that is not a ULID, so no id can spell another tenant's binding.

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

## 0.135.0

### Minor Changes

- 1dca2da: An operator can now read the capabilities a scope has minted. `HostAdmin.listCapabilities` returns the directory `ctx.capabilities.list` reads from inside a module, newest first: for each link share or claim link, what it may do (its entity, keys and operation allowlist, or the principal a claim link yields), who minted and revoked it, when it expires and how often it has been used. Live capabilities are listed unless you ask for `includeRevoked`, and you can narrow to one entity. The read is paged: pass the previous page's `nextCursor` as `cursor`, and `nextCursor` is set only when more records follow, so a scope with hundreds of links can be read to the end. A record never carries a secret or a hash. The control plane serves it at `GET /tenants/:t/scopes/:s/capabilities`, to staff only, and reads a hosted scope's directory through the vertical's own `/internal/capabilities`. `ControlPlaneStaffClient.listCapabilities` calls it, and the console's scope page has a Capabilities card. `capabilityStatus` in contracts names a record's standing (live, used up, expired, revoked).
- 8c64633: Refused lifecycle moves can now be read back row by row. `HostAdmin.listRefusals` returns a scope's recorded refusals newest first: the record, the state it was in, the operation, where that operation leads when it is legal, who tried and what kind of actor they are, the problem code (`invalid_transition`), and the call it happened in. You can narrow it by record, actor, operation, call or time window, the same way you narrow the denial log, and each read leaves an access-log entry.
- 5d41454: Add `readScopeTimeline` / `readScopeHistory`: the scope-wide counterparts of `readTimeline` / `readHistory`. They walk everything in the scope since a watermark (the last applied event `id`), each entry carrying the `entity` it was about, optionally narrowed by `entityType`, decoded with the same null-is-a-fact semantics as the per-entity reads. Like them, they check no permission — the caller's check in front of a scope-wide walk must itself be scope-wide. New contract schemas `scopeTimelineEntry` / `scopeHistoryEntry`, and the timeline contract suite covers the walk on both adapters.

## 0.134.0

### Minor Changes

- 4347933: An entity may mark `outsideText` fields: text written by someone outside the module that is not the subject's personal data (a provider's or a remote site's error, a subject line, a raw header). Like `erasable`, such a field is refused in an `emits.payload` at compile time, and it is emitted to `model.json`.

## 0.133.0

### Minor Changes

- a08c42e: Type delivery and dead-letter consumers as ModuleId | ExecutorConsumerId instead of branding executor keys as module IDs. Runtime accepted values are unchanged. Export the executorConsumerId schema and parseExecutorConsumer helper so callers can distinguish executor keys before using a consumer as a module ID.

## 0.132.1

## 0.132.0

## 0.131.0

### Minor Changes

- 012b2c8: The admin log now records who a service acted for, and the dashboard's tenant credential reaches only the routes the dashboard uses.

  - An admin-log entry carries `onBehalfOf`: the principal and tenant of the person the actor acted for, plus the impersonation stamp when a staff member was acting as them. `actor` is unchanged and still names the credential that executed. A row written with nobody behind it has `onBehalfOf: null`, which is also how every earlier row reads.
  - `ScopeHost.attributed(onBehalfOf)` returns a view of the host whose admin rows carry that person. This covers the `admin` surface and host-level writes such as `provisionScope`. Each view is independent, so concurrent requests never see each other's person. Both adapters implement it, and the contract suite holds them to it.
  - A tenant token can name the person it was minted for. `POST /tenant-tokens` accepts an optional `principal` and `impersonation`, and the control plane writes every admin row for that token through an attributed view. The person is attribution, not authority: what the token may reach is decided by its tenant alone.
  - The tenant credential's allowlist names each route under `/tenants/<own>/…` instead of one catch-all per method. It no longer reaches the tenant's own status, entitlement revocation, redrain, adopt-serving, unsuspend or unarchive.
  - A tenant credential may grant its own tenant only an entitlement that a vertical it can see declares, or that vertical's bare slug. It cannot set plan fields.
  - `rebind-vertical` answers 404 when a confined caller names a target vertical it cannot read.

## 0.130.1

## 0.130.0

### Minor Changes

- b53ecff: The vertical host can now record which of an operation's declared output fields each response actually carried, the observed half of field coverage. It is off by default and nothing turns it on yet, so a request costs and returns exactly what it did before. When the platform arms it, each mounted operation's response is checked against the field names its `output` declares: top-level fields only, the first entry of a list or paged read, at most 200 names. The result is written to the invocation record and its log line as `outputFields: { present, empty, absent }`. A field that comes back `null` counts as `empty` rather than as returned, so a column that is always null does not look used. Only declared field names are recorded. A value never is, and neither is a response key the declaration does not name.

  Known gap: calls through the MCP endpoint are not walked yet, so a field that only an MCP client reads looks unread.

  A declared environment variable can no longer use a name starting with `SUBSTRAT_`. That namespace is the platform's, and a key there could have switched on a platform setting from a vertical's own settings form. The deploy check already refused the prefix for bindings.

- 8236531: A refused lifecycle move is now recorded. When an operation fails because `assertTransition` refused the move, the kernel writes the attempt to its own table after the rollback, the way a denied permission is recorded. The row holds the record, the state it was in, the operation, where that operation leads when it is legal, who tried, and in which call.

  `assertTransition` takes the record as an optional last argument (`{ entityType, entityId }`), and the work-order and booking engines now pass it. The HTTP response to a refused move is unchanged.

  The process map's lifecycle read now also returns the window's refused moves.

## 0.129.0

### Minor Changes

- b213bfc: A directory restore now builds the directory's `_substrat_*` tables from the running code's own schema and takes only the rows from the dump (#1898), as a scope restore has since #1883. Before, it replayed the dump's `CREATE TABLE` for these tables too, and the directory holds `_substrat_tenant_tuples` and `_substrat_roles`, which every tenant-level permission check reads. A dump declaring their columns `COLLATE NOCASE` made a tenant-level grant or role match without case. The rules are the scope restore's: a column the dump lacks takes the default; a column this code does not know is kept as a plain untyped column, lowercased, with its values; a column named for SQLite's rowid is refused; a `_substrat_*` table this code does not build is refused, naming every such table. The schema pass runs inside the restore's transaction, before any row goes in, so a refused dump leaves the directory as it was. A dump taken before the schedule switch's record existed gets that record backfilled from its own admin log inside the same transaction, so a backfill that fails rolls the restore back instead of committing it without the record.

  A table a restore replays may no longer declare a foreign key to a `_substrat*` table (case-folded, whatever the quoting, with or without comments between `REFERENCES` and the name). With foreign keys enforced, the kernel's own writes to that spine table (a revoke, a restore's re-point) could otherwise fail on the vertical's rows. Every dump check refuses it: the scope and directory restores on both adapters, and `substrat scope pull` / `restore`. The same rule holds a module's own SQL: `ctx.sql` refuses such a statement as a `forbidden` `spine_write`, and so does every migration a scope applies, which then fails the scope closed with the migration recorded as the failure.

  The SQL scanner the spine guard reads statements with, and the spine prefix, now live in `@substrat-run/contracts` (`tokenizeSql`, `SPINE_PREFIX`, `namesSpineTable`, `referencedTables`, `referencedTablesIn`), so the guard, the dump checks and the CLI's foreign-key ordering of a dump read `REFERENCES` one way. The CLI's own regex missed a target behind a comment. New kernel exports: `assertNoSpineReference`, `SYSTEM_SWITCHES_TABLE` and `dumpCarriesSystemSwitches`. A directory dump carrying a table in the search index's namespace is refused too, since a directory has no search index. `pnpm lint:spine-ddl` holds the directory's additive spine columns to the same nullable-with-no-DEFAULT rule as a scope's.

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
- ba75c81: The request histogram and facets can read the router's Analytics Engine datapoints instead of scanning Workers Logs (#1904). The platform entry hands a routed request's operation, problem code and principal kind back to the router on `x-substrat-invocation-record`; the router writes them into its datapoint and strips the header. `createCfObservabilityReader` takes `requestsFromRouterSince`, the instant from which request reads come from the router's dataset; before it, and when it is unset, they come from Workers Logs as before. `invocationLevelOf` moves to `@substrat-run/contracts/invocation-record` and is still exported from the kernel.

### Patch Changes

- f79e8ba: A scope restore, fork or preview carry now builds every `_substrat_*` table from the kernel's own schema and takes only the rows from the dump (#1883). Before, it replayed the dump's `CREATE TABLE` for these tables too, so a dump could change the schema the permission checker reads. A dump declaring `_substrat_tuples.object` as `COLLATE NOCASE` made a grant on `aiTurn:x` also answer for `aiturn:x`. The rows go in by column name:

  - a column the dump lacks takes the kernel's default, so a dump taken before a column existed still restores. `_substrat_schedule_state.kind`, which is part of that table's key, is derived from the row the way the wake-time rebuild derives it;
  - a column the kernel does not know, from a newer kernel's dump, is kept: it is added as a plain untyped column (no type, collation, constraint or default), with its values. It cannot change how the columns the permission checker reads compare. A later kernel that adds the column for real finds it already there, which is why every additive spine column is nullable with no DEFAULT (`pnpm lint:spine-ddl` now refuses one that is not). A column named for SQLite's rowid (`rowid`, `oid`, `_rowid_`, in any case) is refused instead, since a real column by that name shadows the rowid the kernel reads. An added column is spelled lowercase, as every kernel column is;
  - a restore into a node scope skips the spine tables a Durable Object's scope builds and a node scope keeps in its directory or not at all (`_substrat_roles`, `_substrat_tenant_tuples`, `_substrat_entitlements`, `_substrat_identity_links`, `_substrat_connection_keys`, `_substrat_meta`, `_substrat_migration_bookmarks`), so a DO's dump loads there;
  - any other `_substrat_*` table the kernel does not build is refused with `validation_failed`. The error names every such table and says the dump came from a different kind of host or a newer kernel. The refusal happens inside the load's transaction, so the target scope keeps everything it held.

  A vertical's own tables still take the dump's `CREATE TABLE`. A table named in the search index's namespace, in any case, is skipped like the index itself. Building the spine from the kernel covers the scope restore only: a directory restore still replays its dump's DDL. Every dump check, the directory restore's and `substrat scope restore`'s included, now also refuses a dump that lists a column twice in one table (case-folded), as it already refused a table listed twice.

  When a restore re-points scope-level grants and a moved grant meets one the dump already holds for the destination scope, the kept row is now decided by a rule (#1882). Before, the moved row always replaced the other one, including its revocation and expiry, so a revoked or expired grant could replace a live one. Now the higher-ranked grant is kept: live (not revoked, not expired) above revoked above expired, since a revocation is evidence and an expiry is not. On a tie the destination's grant stays. When two live grants meet, the one kept takes the earlier of their two expiries (no expiry counts as the latest), so a restore never lengthens a grant's life.

  `repointScopeGrants` takes a fourth argument, the time expiry is judged at. A spine table is recognised by the spine guard's `_substrat` prefix without regard to case, the way SQLite resolves a table name, so `_Substrat_tuples` cannot bring its own DDL either. New kernel exports: `isSpineTable`, `assertSpineTablesBuilt`, `dumpRowsInsert`, `spineColumnAdditions`, `spineRowsInsert`, `KernelColumnsOf` and `SCHEDULE_STATE_KIND_OF_OP`. New `@substrat-run/adapter-sqlite` export: `DO_SCOPE_ONLY_SPINE_TABLES`.

## 0.127.0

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

- c78e713: Restoring, forking, snapshotting or carrying a scope onto a new version now re-points only the scope-level grants of the scope the copy came from (#1869). Before, it re-pointed every stored grant whose object started with `scope:` in any letter case, so an entity-narrowed grant stored on an entity typed `Scope` or `SCOPE` (possible before #1856) became a grant on the whole destination scope. Such grants now keep their entity.

  A copy the platform exported itself (a fork, snapshot, preview, carry onto a new version, adoption or rebind) moves exactly the grants on its source scope and nothing else, so a carry, whose source is its destination, moves nothing. A copy a caller supplies (a restored backup, an uploaded file) does the same when it holds a grant on the scope it says it came from. When it does not, or names no source (as when `substrat scope restore` loads a local world), the old rule applies without case folding: `Scope:` and `SCOPE:` objects stay put, and an entity typed exactly `scope` still moves, since nothing tells it from a scope grant there (the write verbs refuse that type since #1856). A supplied copy that holds grants on its source and also on a third scope, neither its source nor its destination, is refused with a message naming them, and the target keeps what it held. In a platform copy such a grant authorized nothing where it came from, and it is left as it is. A dashboard upload passes the uploaded file's own `scopeId` as that source when it is a scope id, as a separate `sourceScopeId` beside the dump (the restore route and `ScopeHost.restoreScope` accept it), so an upload of another scope's export re-points exactly; the dump's own ids are unchanged. `/internal/restore` accepts an optional `sourceScopeId` and `exact` (refused together without a source), and the control plane sends them on every restore, adoption, rebind, preview fork and carry. A vertical built on an older `@substrat-run/vertical-host` ignores them and keeps the old rule until it is re-pushed.

  A kernel namespace (`principal`, `org`, `tenant`, `scope`, `role`, `connection`, `capability`, `system`, `vertical`, in any case) is now refused as an entity name by `defineEntities` and `emitModel`, as an entity type in a manifest's `entityRelations`, `attachmentTargets`, `liveTargets`, `searchables`, `lists` and `ui.entityViews`, and as an `entityGrants` shape in a pushed deploy manifest or a manifest published through `POST /verticals/:slug/versions` (a version already stored stays readable). So a module finds out when it emits its model or registers, not at its first `ctx.link`. A name that only starts with one, such as `scopeItem`, is fine.

  The connection-grant read-back (`connectionGrantsInScope`) now matches `connection:` and `granted:` case-sensitively, and the permission walk holds every tuple its readers return to the requested relation prefix exactly, so a relation spelled `Role:` expands no role.

  New exports: `RESERVED_NAMESPACES` and `isKernelNamespace` from `@substrat-run/contracts`, `repointScopeGrants` and `RepointSource` from `@substrat-run/kernel`, and `scopeRepointContractSuite` from `@substrat-run/contract-tests`.

### Patch Changes

- e1526a0: `buildOpenApiDocument` now gives a path parameter the schema of the input field it fills, so a `pattern` or `minLength` the field declares appears on the path too (#1870). The mount writes the path value over that field and parses it, so the constraint was already enforced; the document used to say only `string`, and on a read it appeared nowhere. A field that is not a plain string keeps `string`, since a path segment is always text.

## 0.125.0

### Minor Changes

- e8d4860: An entity-narrowed permission check that walks through a camelCase entity type (`aiTurn`, `widgetSession`) now answers instead of throwing (#1856). The tuple grammar `objectRef` accepts an upper-case letter in the namespace half; nothing it accepted before is refused. Edges and grants already stored on a camelCase type (from `ctx.link`, `ctx.grant`, `HostAdmin.grant`, `grantEntityLocal`, or a capability's root) now take effect, where before a check that reached them threw. An event's `authorization[].grant` (K-34) takes the same grammar, so an operation authorized through a grant on a camelCase entity now records that grant and emits. Before, the event failed its own envelope parse and the operation failed. The envelope schema only widens: every value it accepted before still parses.

  `ctx.link`, `ctx.grant`, `ctx.capabilities.mint`, `HostAdmin.grant` and `HostAdmin.grantToOrg` narrowed onto an entity, and `grantEntityLocal` now refuse a malformed entity ref when it is written, with `validation_failed` (error name `Substrat.validation_failed`, HTTP 400). A ref is malformed when its `entityType` is empty or has anything other than letters, digits, `_` and `-` (a colon, whitespace, a dot, non-ASCII), or its `entityId` is empty or has whitespace. An `entityType` that is one of the kernel's namespaces (`principal`, `org`, `tenant`, `scope`, `role`, `connection`, `capability`, `system`, `vertical`) is refused too, in any case; a type that only contains one, such as `scopeItem`, is fine. `ctx.revoke` does not check the grammar, so a grant stored earlier can still be removed. Refs already stored are not rewritten, and every stored ref the walk could read before still reads the same way. New export: `entityObjectRef` from `@substrat-run/contracts`.

## 0.124.0

### Minor Changes

- 02942e0: `GET /platform-requests/backlog` now also reports how many platform requests are still waiting (#1840). Until now it counted only the requests the platform had given up on, because a waiting request lives in its app's own storage and nothing indexed it across the fleet. The platform's scheduled sweep already visits every active app to deliver those requests, so each pass now records what it found as one sweep-run row: a new `platform-request` kind, unit `fleet`, with the pass's totals in a new `platformRequests` field. The route reads the newest of those rows and returns `pending: { count, asOf, floor }`, where `asOf` is when that pass ran. The count is only as fresh as the last pass. `pending` is `null` when no pass is on record, which is a different answer from `0`. `floor` is true when that pass could not reach every app, so the real number may be higher: an app whose drain failed, an app skipped because its migration failed (counted as `skipped` in the totals), or an app with no deployment to reach (`unreachable`). The existing fields are unchanged. An app cannot write this row: a batch of sweep results sent from an app's own storage that claims the `platform-request` kind is refused.

### Patch Changes

- 45421e8: `sweepRunsPayload` now refuses any entry whose `kind` is not `schedule` or `freshness`, instead of naming the three other kinds one by one. A scope-drained sweep batch only ever legitimately carries those two, so a kind added to `sweepRunKind` later is refused by default rather than silently accepted from a scope batch.

## 0.123.0

### Minor Changes

- f56e9eb: New delegation vocabulary for token exchange at a team auth server: `DELEGATIONS_CONFIG_PREFIX` (`substrat:delegations:<host app scope id>`), the `delegationGrant` / `delegationGrants` schemas for its value (each actor app with the host permissions it may act with), and the RFC 8693 constants `TOKEN_EXCHANGE_GRANT_TYPE` and `TOKEN_TYPE`.
- ae19d01: The event explorer now groups by a payload field only over events whose PII class is `none`. Before, grouping by a field such as `email` or `body` gave one row per person or per message. Events classed as pseudonymous or direct personal data are now left out of the rows and counted separately, in a new `withheldPersonal` number beside `erased`, so you can see how many were left out. An event with an unrecognised class is left out too. For a payload grouping, the event total is now the grouped events plus `erased` plus `withheldPersonal`. Grouping by event type, operation, actor, version, entity type, PII class or invocation still counts every event.

  The class belongs to the whole event, not to one field, so an event classed `none` that carries personal data anyway is still grouped. The explorer is also not the only way to read the outbox: the SQL console and the table browse read the same events and are not narrowed by this change.

  An app pushed with Substrat packages from before this release cannot withhold anything itself, so the control plane no longer passes on its payload groupings. It answers with no rows, counts every event that was not erased as withheld, and sets `withheldReason` to `vertical-predates-rule`. Grouping that app's events by type or any other built-in dimension still works. Pushing the app again is not enough on its own, because its version ranges do not reach this release: update the app's Substrat packages to this release, then push it.

  The access log entry for an event-explorer read now records `withheldPersonal`, and `withheldReason` when it is set, so an audit shows what a read held back.

  In the dashboard's Logs › Events view, a payload grouping shows how many events were withheld as personal data, and says so plainly when all of them were. For an app on older Substrat packages, it says that payload groupings are unavailable until its packages are updated and it is pushed again.

- 30b09c6: A module switched off with the schedule kill switch now stays off, without a gap, when its scope's storage is wiped or restored from an older backup dump. Before, the scope was re-provisioned first and the switch was put back in a second call, and a scheduled run could land in between. Now the reconcile, provision or dump restore that brings the scope back also switches the recorded modules off, in the same step. This applies only to the scope being provisioned or restored. It does not cover a point-in-time rewind of a scope (#1819): the module can still run until the platform's next sweep. A vertical gets this once it is redeployed on this release. Until then the platform still switches those modules off after the call, as it did before.

### Patch Changes

- 6b3cb45: A Durable Object's SQLite holds at most 100 columns in a table and in a result set, and the SQLite adapter now refuses the same, so a vertical's own suite sees what a hosted scope sees. A module query returning more than 100 columns, and a migration that leaves a table wider than 100 (from `CREATE TABLE` or `ADD COLUMN`), fail with the Durable Object's own messages; the migration is rolled back and the scope fails closed. Restoring or forking a dump that holds a table over the limit onto a Durable Object is refused up front, with a sentence, instead of failing partway through with a bare `SQLITE_ERROR`. Restoring the same dump on the SQLite adapter still works. `DO_SQL_LIMITS.columns` is the new limit.

  A SQLite-adapter scope that already holds a table over 100 columns (a generated column and an fts5 table's hidden columns count, as they do on a Durable Object) will fail its next migration, with a message naming the table, because the check judges every table after each migration.

## 0.122.1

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

- 45b927e: Promoting a version now shows the migrations it would run, each with its SQL.

  `substrat push` carries every module's SQL migrations in the deploy manifest: the module, the migration's version and its SQL, in the order the host runs them. That includes the index migrations nobody writes by hand, which a module's `searchables` and `lists` declare. The kernel's new `moduleMigrations` is the one list of them in order: both hosts apply exactly it, and the push reads it from the vertical's own kernel. A vertical whose kernel predates it, and whose modules declare searchables or lists, carries no SQL rather than a short list. It is a new optional `migrations` field, so earlier CLIs and stored versions keep working. A version pushed before this field existed has no SQL to show. A set too large to carry is left out with a warning, and the push still goes through: over 2000 migrations, over 512 KiB of SQL, or a manifest that carrying them would take past 1.5 MiB. That last bound is the one that matters, because the platform stores each manifest in a single database row with a limit of about 2 MB, and JSON escaping can make SQL much larger than its own size.

  A new owner-only read, `GET /verticals/:slug/versions/:id/migrations?base=<versionId>`, returns the migrations a version adds on top of another, bounded in count and size. It also lists apart any shipped migration whose SQL was edited, since a scope that already ran it will not run it again. Only the vertical's own team can read it, because migration SQL describes a schema.

  In the dashboard's promote dialog, the schema section lists each new migration by id, with its SQL collapsed underneath. For a version that carries no SQL (pushed by an older CLI, or over the size a manifest carries), it says "SQL not available for this version" and asks for the acknowledgement, whether or not the registry refuses. `substrat promote` prints the permission diff and the new migrations' SQL when the registry refuses, so `--ack-permissions` and `--ack-migrations` answer something you have read. The permission diff is the dashboard's own, now in `@substrat-run/contracts`, and a change it does not itemise (an export or import, which module declares a key) is named rather than printed as no change.

  A change to SQL migrations alone does not yet move the migration digest the registry compares, so the registry does not require an acknowledgement for it. The dashboard asks anyway, and says that it is the one asking.

  Listing a vertical's versions no longer reads each version's whole manifest, only the two fields a version record shows, so a vertical with a long migration history lists as fast as before.

## 0.120.0

## 0.119.0

### Minor Changes

- bb10d6d: Staff can read every tenant's connection health in one call.

  `@substrat-run/contracts` adds `deriveConnectionHealth`, which turns a connection's recorded outcomes (`lastOkAt`, `lastErrorAt`, `status`) into one of `healthy`, `erroring`, `stale` or `never-used`. A connection with no recorded outcome is `never-used`, never `healthy`. It is `stale` once its last success is `CONNECTION_STALE_DAYS` (7) old. `deriveExpiryWarning` flags a known grant expiry within `CONNECTION_EXPIRY_WARNING_DAYS` (7). `toConnectionHealthEntry` projects a connection onto an explicit allow-list of fields (`connectionHealthEntry`, strict), so neither a credential nor `createdBy` or `scopes` can reach the row.

  `@substrat-run/control-plane-api` adds `GET /connections/health`, a staff and service read. Tenant and builder credentials are refused. It filters by `status` (the derived state), `provider`, `tenantId` and free text (`q`, matched before paging so it finds rows on any page). It is cursor-paged, ascending by connection id only; `order=desc` is refused. The response carries the summary counts (`expiring` for a grant ending inside the window, `expired` for one already past it), the stale and expiry windows it used, and connector dead letters counted per provider over the last seven days from the ops-failure record. A count that reaches the read's bound is marked `capped`.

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

- e7113ea: Staff get a fleet-wide read for "is the platform's own intent drain keeping up".

  `@substrat-run/contracts` adds `platformRequestBacklog` / `PlatformRequestBacklog`: a count
  of platform-intent deliveries the drain has given up on TERMINALLY, over a window — never a
  queue depth. A still-`pending` intent lives in the vertical's own scope DO (K-31) and is not
  observable fleet-wide.

  `@substrat-run/control-plane-api` adds `GET /platform-requests/backlog` (staff/service
  only, tenant and builder credentials refused). It sums the ops-failure record's
  `intent.<kind>` rows — the same one `/connections/health`'s connector dead-letter count
  already reads — across every intent kind the platform registers plus one
  `connector:<provider>` kind per provider that has (or had) a live connection, over the same
  7-day window and per-kind bound as that dead-letter count. A count that hits the bound is
  marked `capped`.

  This is the backend half of the console's new Health → Services page (#1690 §2), which
  composes it alongside the existing connection-health summary, sweep-run record, service
  metrics and version-registry reads. No other package changed.

## 0.118.0

### Minor Changes

- 030fafd: A vertical bound to a team auth server accepts only bearer tokens minted for it.

  Before, when no `audience` was configured, the relying party's bearer fallback checked only the token's signature and issuer. Every app on a team auth server shares that issuer, and so does any client that registers itself there. So on every route, a vertical accepted another app's `id_token` and an access token requested for another vertical's MCP endpoint. Cookie sessions were never affected.

  Now, when the delivered config marks the issuer as shared (`substrat:auth:shared-issuer` = `"true"`, exported as `SHARED_ISSUER_CONFIG_KEY` from `@substrat-run/contracts`), a bearer is accepted only if it is the app's own:

  - its `aud` names the app's MCP resource on the origin the request reached (`mcpResourceOf`). That is an MCP client's access token, whatever client requested it.
  - its `azp` / `client_id` is the app's client id. Every one that is present must match.
  - it has neither claim, and its `aud` is exactly the app's client id. That is the app's own `id_token`. A multi-valued `aud` with no `azp` is refused.

  Anything else is a `401`. A configured `audience` still wins, as before. `oidcRpAuthProvider` takes the marker as `sharedIssuer`, and `instanceAuthFor` reads it from the delivered config. `AuthProvider.resolve` takes an optional second argument, the request URL. A caller that omits it (every existing one) gets the origin from the `Host` header.

  **Issuers you configured by hand are unchanged.** Supabase, Auth0, Keycloak and the like carry no marker, and their bearers are checked exactly as before. To hold them to one audience, set the connection's `audience` (`authenticated` for a Supabase access token, the API identifier at Auth0).

  The dashboard delivers the marker beside `substrat:auth` at install and on an Identity change. The issuer decides whether it is shared, not the part of the form it was picked from, so a hand-typed issuer URL that is one of the team's auth servers is marked too. The same classification runs at install, on an Identity change and in the heal. Apps installed before this get it the next time anyone on the team opens the Apps list, from the same pass that registers their MCP endpoint. That pass retries on later loads until the marker lands. It also retries while one of the team's auth servers cannot be located, so apps bound to it are never mistaken for apps on an outside issuer. Every delivery it could not make is logged, marker failures included. On a team with no auth server left, it clears the marker from every app that still carries it. An existing install is protected once both halves are live: this dashboard, and a deploy of the vertical built against this `vertical-auth`.

  The dev issuer's `/dev/token` now mints for `substrat-dev` by default, the client `devLogin` signs in as (it was `dev`), and `devLogin` applies the team rule, so a script that works locally works hosted. A script that passed `audience: 'dev'` explicitly, or that points `devLogin` at another client id with `OIDC_CLIENT_ID`, must now mint for that client id. `DEV_CLIENT_ID` is exported.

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

- 429cc84: A vertical can tell its identity pool who is a member, so a login's "Your places" list at a team auth server stays in step with the app.

  `@substrat-run/vertical-auth` adds `placesReporter`, built from an instance's delivered identity, and three calls on top of it:

  - `observePlace` reports what a resolve just established. Call it after `/api/me` resolves a signed-in subject: bound means present, unbound means absent. It goes once per login per isolate, and again after an hour.
  - `unbindMember` removes a member's binding and reports the place gone.
  - `reportScopeMembers` sends the whole set bound in a scope. Run it from your provision hook, which the platform's reconcile re-runs, and a report that went missing is repaired. A scope with more than 10,000 bindings is refused and logged rather than half-sent.

  Reports are best-effort and never throw. They go only to an issuer that publishes `/.well-known/substrat-places`, so an external issuer (Supabase, Auth0, …) is never sent one.

  `IdentityDO` gains `unbind(scopeId, sub)` and `subjectsOf(scopeId, limit)`. `unbind` is the directory's first removal: it takes the binding away and never re-opens the owner seat.

  `@substrat-run/contracts` exports the shared vocabulary:

  - `place`, the exact entry: tenant, scope, hostname, name.
  - `placeRegistration` / `placeRegistrations` and `PLACES_CONFIG_PREFIX`, which is how the platform registers a team's apps at an issuer.
  - `placeReport` and `MAX_PLACE_MEMBERS`, what a vertical sends.
  - `PLACES_DISCOVERY_PATH` / `placesDiscovery`.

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

- fb37a3e: Three more spine reads check what they return instead of casting it.

  The delivery list an event's effects carry, the scope's dead-letter list and the denial summary
  grouped by operation each read stored columns and handed them back typed as valid, without asking
  the value. A delivery whose `attempts` was `-1`, `1.5` or text reached a caller typed as a
  non-negative integer. They are decoded against their published schemas now, on the same rule as the
  history and denial reads.

  **A column with an honest empty value comes back empty, and says so.** A nullable column that
  does not decode (a delivery's error or call id, a bucket's operation) reads as `null` beside a new
  optional `decodeError` on `EventDelivery`, `DeadLetter` and `DenialOperationBucket`. A healthy row
  carries none, so a clean list reads exactly as it did.

  **A column with none is refused, naming it.** `attempts`, a time, an id or a consumer that breaks
  its schema throws with the column named, rather than being returned as though it were fine.

  Two additions to `@substrat-run/contracts`, both additive. `DeadLetter` had no schema and is now
  one (`deadLetter`); its type is unchanged. `deliveryConsumer` names what a delivery's consumer can
  be: a module id, or `executor:<id>` for an executor, with whatever id registration accepted (it takes any string). The contract used to type it as a bare module
  id, which an executor's delivery never was; `EventDelivery.consumer` accepts both now, and its
  inferred type is the same.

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

- d7eb089: A vertical's MCP endpoint accepts a bearer token only if the token was minted for it.

  The endpoint `mountOperations` mounts now refuses a JWT whose `aud` does not name the endpoint's own resource identifier, the same string its RFC 9728 document publishes (`https://<host>/api/mcp`, or the `resource` a vertical pins). The answer is a `401` with `error="invalid_token"` and the usual `resource_metadata` challenge. Before, a token that another vertical's endpoint requested from the same issuer was accepted, and so was an `id_token` presented as a bearer, because the resolver behind the endpoint checks only the signature and the issuer. Every vertical on one team auth-server shares that issuer. The check runs before the vertical's resolver and can only refuse: a token with the right audience still has to pass the resolver's own verification. A request with no bearer (a cookie session), or with a bearer that is not a JWT, is still the resolver's to judge.

  If you hand an MCP client a token out of band, mint it with the endpoint's URL as its audience. The dev issuer takes `audience` on `/dev/token`.

  `@substrat-run/contracts` exports the one computation both ends of the identifier use: `mcpEndpointPath`, `MCP_ENDPOINT_PATH`, `mcpResourceOf`, and `MCP_RESOURCES_CONFIG_PREFIX`, the delivered-config key a team auth-server reads its registered MCP resources from.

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

## 0.115.0

### Minor Changes

- 1a6fe4d: `HostAdmin.listIdentityMemberships(actor, provider, externalId)`: which tenants a central-pool login is in, with each tenant row, the login's principal in it and the scope the link was made in — one directory read and one access-log row, where composing it from `listIdentityTenants` + `getTenant`/`resolveIdentity` per tenant cost 2N+ reads. Central pools only, as `listIdentityTenants` is.

  `GET /verticals` takes `ownerTenant` and `visibleTo` for a staff/service caller that wants one tenant's slice rather than the registry. Both only narrow, and both are ignored for a builder session, whose view is fixed by its auth.

  Dashboard: every `/api/*` request used to resolve its caller through a chain of directory round trips that grew with the number of teams the login is in — about three seconds for a login in ten. It is now one read, reused for 30 seconds; the idempotent self-heals (pool registration, role reconcile, catalog seed) run once per isolate instead of once per request; the deployment and app routes ask their independent reads together and no longer hydrate every version of every vertical to check that one slug is yours; and metrics reads are remembered for a minute per data centre (logs never are).

## 0.114.0

### Minor Changes

- f58aa74: An app's **Flow** view now lists **deliveries that gave up**: every event a handler failed on and will not retry, newest first, with the record it was about, the handler that failed, how many times it ran and the error it threw.

  Before, you could only see a failed delivery by opening the event that caused it, so you had to already know which record to look at. A handler inside your app doesn't retry, so a single failure is final, and these are the rows that need someone. Deliveries that are still being retried aren't listed. If the list can't be read, the view says so; it doesn't show an empty list that looks like nothing went wrong.

  For platform code, `readDeadLetters` in the kernel is the read behind it: paged, with no payloads. Both hosts expose it as `deadLetters`. The vertical host serves it on `/internal/dead-letters`, and the control plane serves it on `/tenants/:t/scopes/:s/dead-letters`, where each read leaves an access-log row like the other event reads.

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

- 7e6f925: Everything one request did can now be read together, and counted by request.

  Two reads already followed cause: backwards from an event to what set it off, and forwards to what it set off in turn. Both follow the chain, so both miss a sibling — and a sibling is most of what someone means by "what did this request do". An operation that raises two unrelated events leaves two records with no link between them; from either one, the other is invisible.

  Reading by request returns them together, oldest first, including anything the request's handlers raised while it finished up. It says when it is showing only part of a large one, rather than presenting a fragment as the whole.

  Requests also became something you can group by. The platform's set of ways to slice events — by type, by who, by operation, by version — could not include the request, because until recently there was nothing to group on. Now "which requests did the most" is a question with an answer.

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
- 221f94a: A drained event now carries `causedBy`, so the causal link survives the trip to Tier 2.

  The outbox has stored `caused_by` since #1237 — the event a given event was emitted in reaction to, and the only thing that lets a backwards walk continue past a consumer hop, where neither the operation nor the authorization chain can help. The shape a drain publishes did not carry it. Both adapters read the row with `SELECT *`, so the column was right there, and both then built the result from the envelope plus `operation` and `version` — and the envelope's own parse strips what it does not declare.

  The consequence was not a missing field but a false one: the lake's `caused_by` would have been null on every row, reading as "nothing ever had a cause" rather than "this was never shipped". Sixteen of the outbox's seventeen shippable columns made the trip.

  `causedBy` is required-and-nullable, exactly like `operation` and `version` beside it: the drain always has an answer, and "nothing was being delivered" is spelled `null` rather than by omitting the key. It reads from the outbox column rather than the envelope, on `version`'s precedent — the host stamps it during a delivery, so module code can neither forge nor suppress it.

  The contract assertion lives where a non-null cause actually exists, in the causal-walk test rather than the drain test. A presence check over a directly emitted event would pass just as well against a hard-coded `null`, which is the bug itself; asserting that the drain reports `step1.id` for the consumer-emitted event, and `null` for the one that began the chain, fails on both.

## 0.111.0

### Minor Changes

- f08bfc4: `calendarDate` joins `instant` in `@substrat-run/contracts` as the other half of the platform's time contract (#117): a `YYYY-MM-DD` day with no time and no zone, checked for a real month and day, unbranded so an engine can adopt it for a field it already exposes without changing any caller's type. engine-absence's `isoDate` is now that schema, which tightens its date inputs from a shape regex to a real date check — `2026-13-45` was accepted before and is refused now.
- aaafae3: Every event in an app's history now has a **Why?** beside it, and it answers.

  Open the history of any record and follow one of its events backwards: each step names the event that produced it, back to the request or the scheduled run that set the whole thing off. "This invoice exists because that timesheet closed, because the Monday sweep ran." That chain is read from what was recorded at the time, not reconstructed afterwards and not sampled — so it is the same answer every time, for every event, however long ago.

  The last line of the answer is the part that matters most, because it says how far the trail actually goes. A chain that reached the operation which started it and a chain that ran out of recorded history look identical otherwise, and presenting the second as the first would let someone conclude that an automatic step began work it only continued. So the ending is always stated: this is where it started, or this is where the record stops, or there is more above this than one read follows, or the trail names something the app no longer holds, or — which should never happen — the trail loops back on itself, and the record needs looking at rather than reading further.

  Events recorded before the platform stored causes say exactly that. Nothing guesses at a missing link, and no chain is presented as complete unless it is.

- 1b2506c: Every event in an app's history can now be followed **forwards** as well as backwards: **What did it do?** opens what it set off.

  Each step shows which handlers the event reached, whether they finished, and what they raised in turn — expanding as far as the trail goes. Between this and the existing **Why?**, any event in an app can be opened in either direction: what led here, and what followed from here.

  Handlers are reported in three states that are deliberately not merged. One that finished, one that failed and will be tried again, and one that failed and has been given up on all look alike in the underlying record — and telling a customer something will retry when it will not is the kind of wrong that gets noticed at the worst moment. The number of attempts and the last error travel with each.

  Where an event reached nothing, that reads as "no delivery recorded", and says why it is ambiguous: either nothing handles that kind of event, or the work has not run yet. The record holds arrivals, not their absence, so the two cannot be told apart and the screen does not pretend otherwise.

  There are no timings, on purpose. The platform does not record how long an operation took, and a column of plausible-looking numbers would be worse than an honest absence.

## 0.110.0

### Minor Changes

- a195037: The denial-log filter has one encoder. `denialFilterParams(filter)` and its URL-suffix
  form `denialQuery(filter)` now ship from `@substrat-run/contracts`, beside the
  `denialFilter` schema they serialize, and every client uses them instead of its own copy
  — the control-plane client, the platform's vertical client (the hosted branch of the same
  two reads, which adds `scopeId`), and the admin console. A field added to the filter now
  reaches every caller instead of only the ones that remembered to copy the line. The
  control-plane client also drops the dangling `?` it appended to an unnarrowed denial read.
- 8758949: An event now records _why_ it exists, so the trail from a record back to whatever set it off can actually be followed.

  The audit spine already recorded a great deal about every event: who raised it, what authority they held, which invocation it came from, which deployed version was running. None of that is cause. An event raised by a consumer reacting to another event runs on behalf of no invocation at all, so the single most useful question — "this invoice exists; what started that?" — ran out of trail at the first automatic step. The answer existed only in the moment, and was never written down.

  Events raised while another is being handled now carry the id of the event being handled. Following a chain backwards is therefore reading recorded fact, not reconstruction: each step names the one before it, all the way back to the request or the scheduled run that began it.

  Two things this deliberately does not do. It records nothing where there is no cause — an event raised directly by an operation has none, and says so, rather than pointing at whatever happened most recently. And it invents nothing for events already stored: those keep an empty cause, which honestly means unrecorded, because nothing can go back and decide what a past reaction was reacting to.

  Existing apps pick the change up on their own; nothing needs redeploying for the record to start being kept.

- d05689d: Declared-vs-observed findings: the platform now knows what an app **promised** to do, and can say where that differs from what it has actually done.

  A push carries a new piece of metadata — every event type each module declares it emits or consumes, tagged with the module that declared it. That fact previously existed only inside a module manifest in the bundle, so nothing outside the running code could ask "what is this app supposed to produce". With it, an app's dashboard reports a handful of gaps that no traffic-sampling tool can find, because they are gaps where nothing happened: an event type a module declares and has never recorded, a handler that has never had anything to do, a provider the app is set up to use that nobody has connected, and one that is connected but no longer usable.

  Every one of these is a statement about declarations, not a fault, and the wording says so. A provider with no connection is described as work that waits rather than work that fails, because that is what actually happens — connecting it later releases whatever has queued up behind it. Required capabilities the platform binds itself, like an OIDC issuer, are not reported as unconnected providers.

  Two cases deliberately report that they cannot answer instead of answering wrongly. An app running a version pushed before this metadata existed says so, rather than appearing to declare nothing at all; and if an app has recorded more distinct event types than can be compared in one pass, the event findings are withheld rather than calling a type dead because it fell off the end of a list.

  An app whose modules declare no events at all is a third thing, and it now reads as itself: it declares none, which is a fact, rather than as a version too old to ask. It keeps its provider findings, which never depended on declared events. And where either side of the comparison had to be cut short, the card's counts say so rather than printing a partial number as a total — a findings view may not claim to have checked what it never saw.

- 0257dbd: Events now carry when they last happened, not only how many there were — and the flow map can tell a path that stopped from one that never ran.

  A count answers "did this ever work". It cannot answer "is it working now", and the difference is where the interesting failures live: a sync that fired four thousand times and went quiet two months ago looks perfectly healthy on volume alone. Every grouped event count is now accompanied by when that group last saw an event, so the question has an answer.

  On an app's flow map, an event that has been recorded but not in the last thirty days is marked and says how long it has been — visibly different from one that has never been recorded at all, which stays drawn as an outline. The two are kept apart deliberately: a path that never ran may simply not be built yet, while one that ran and stopped means something changed. The findings list makes the same distinction, and words a stopped handler as the thing feeding it having stopped rather than the handler failing, because the handler is the component behaving correctly.

  Nothing is claimed where nothing is known, and the line falls between what was seen and what was not. A type whose recency could not be read is not called stale. Where an app has more kinds of event than can be counted in one pass, nothing is reported as never recorded — a type missing from a shortened list is not evidence that it never happened — while the events that were counted are still judged on how recently they ran.

  Staleness is reported for the event type rather than for a module: the counts are grouped by type, so saying a particular module emitted all of them would be a claim the numbers do not support, and plainly wrong where two modules carry the same type. The modules are named as having declared it, which is what a deploy actually records.

- cb88aa1: One reading of a failed control-plane response. `problemDetail` in `@substrat-run/contracts`
  reads the sentence a failure carried — the RFC 9457 `detail`, the deprecated `error`
  duplicate, a relayed `message`, then the stable `title` — and answers `undefined` rather
  than a fabricated one, so the caller keeps its own fallback. The four clients that each
  restated that fallback now share it; the one that read the deprecated duplicate alone no
  longer shows a status line in place of the reason a request was refused.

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

## 0.108.0

### Minor Changes

- 5cf7ae4: `definePermissions` keeps its input's literal types, and checks the key list it
  is given (#1208).

  `defineOperations(entities, KEYS)` turns a mistyped `permission:` into a compile
  error naming the real keys, and that is worth having — but `KEYS` could not be
  derived from anything a vertical already wrote. The declared surface carries
  every key inside `modules`, except that a manifest is `moduleManifest.parse(…)`
  output: by the time `definePermissions` sees a key it is the branded
  `PermissionKey`, and the literal is gone one step earlier than it looks.

  So the array stays, and the guarantee moves into the platform. `PermissionsInput`
  gains an optional `keys`, `definePermissions` is now
  `<const T extends PermissionsInput>(input: T): T` so the literals survive the
  call, and `PermissionKeysOf<typeof permissions>` reads the union back off the
  result. When `keys` is given, `definePermissions` throws at module load if it and
  the modules disagree in either direction, naming the extra and missing keys — a
  vertical that carried its own "the keys still match the modules" test can delete
  it. Omitting `keys` yields `never` rather than `string`, so a surface that never
  declared them cannot quietly widen `defineOperations` into accepting anything.

  Additive: the runtime value is what it always was, and every existing call site
  compiles unchanged. `demos/todo` adopts it as the reference.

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

## 0.107.0

### Minor Changes

- 4a6c4c3: A pushed version carries what each operation declares it RETURNS (#1321). The
  deploy manifest gains `outputSurface` — operation id plus the field names of its
  200/201 response body, derived by the CLI from the emitted `openapi.json` that
  `pnpm lint:api` already gates. A paged read contributes its ENTRY's fields, not
  the envelope's: the transport's `entries`/`nextCursor` are not the vertical's
  surface.

  This is the fact the platform could not reach. `openapi.json` is built inside
  each vertical and never sent, so the control plane held every declared entity
  field (via `model`) and no way to know which of them anything is capable of
  returning — the question a field-coverage view has to answer before "is it ever
  read" is even worth asking. It rides the existing version-model read, since the
  manifest is already parsed there and the field sits beside the model.

  Field NAMES, not schemas: the question is reachability, and carrying the shapes
  again would duplicate `model` at several times the size. Absent for a vertical
  that emits no `openapi.json`, and a malformed one is skipped rather than
  refusing the push — an observability surface must never cost a release.

## 0.106.0

## 0.105.0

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

## 0.103.0

### Minor Changes

- dc9995c: `emitModel` accepts an optional `version`, rendered as the top-level `version` of `model.json` when supplied and omitted otherwise, so a vertical's artifact is unchanged. Each engine passes its `manifest.version`, which gives the field its first reader: the checked-in `model.json`, gated by `lint:model --check`. The field versions the manifest shape, not the package, and is bumped only when that shape changes.
- adf6bfb: A vertical can start a provider consent round for its own user (connections.md §3.5.3). The credential relay only serves a provider whose credential the tenant admin already holds; one that mints a credential at the end of a browser consent round could be connected from the dashboard alone, which is no use to a bookkeeping bureau whose staff work in the vertical, connect a client company most weeks, and have no dashboard account.

  `requestConnectUrl` (vertical-host) POSTs the new `/internal/connections/connect-url` relay behind the vertical's own `ctx.check`, and gets back a URL to redirect its user to. Consent, exchange, sealing and the upsert all stay on the platform origin that owns the provider's one registered `redirect_uri` — the vertical never sees the client credentials, the code, or the token. The connection is stamped `createdBy` the authorizing tenant principal, the vertical is re-derived from the directory rather than taken from the caller, and a `returnUrl` must be a hostname the calling scope is bound to. `signConnectState` / `verifyConnectState` (kernel) are the signed state the minting and verifying workers share.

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

- b61c4d5: Comment-only. `hostnameRegion`'s docblock claimed the router detects a contradiction
  between a hostname's region and its scope's jurisdiction and refuses the request.
  Nothing does that (#958): the resolved route target carries no jurisdiction to compare
  against — neither adapter's hostname read joins `scopes.jurisdiction` — and the router
  declines the comparison in its own comment. The docblock now says the column records a
  region for a check that is specified and not built, so a reader does not take an
  unimplemented refusal for a shipped one. No schema or runtime change.

## 0.100.0

### Minor Changes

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

- 4b159da: Declared schedules travel with a push (#1232). The deploy manifest gains an
  optional `schedules` field — every module's `scheduleSpec` flattened with its
  owning module id, derived at push from the same `definePermissions(...)` import
  that already yields the permission surface, so it costs zero extra reads.
  Metadata, not code, and in no digest, exactly as the entity model rides;
  versions pushed by an older CLI stay readable and answer null. The control
  plane serves it back per version (`GET /verticals/:slug/versions/:id/schedules`,
  owner-narrowed like the registry and model reads beside it), which is what the
  dashboard's schedule-health view needs: `everyMinutes` exists nowhere off the
  manifest, and next-due and missed-run detection are both derived from it.
- d1a5a58: The service→(vertical, version) join moves behind the control plane (#1231's
  last item). `GET /service-refs` answers what each of a tenant's deployed
  Cloudflare scripts means in signal dimensions: the stable serving script from
  the registry row's own `servingVersionId` (authoritative, where the dashboard's
  scope-derived guess was an approximation) plus each per-version archive script,
  each as a `serviceDimensions` entry — `signalStamp`'s first real consumer, with
  the registry ULID in the stamp and the human label beside it, never inside it.
  Tenant-narrowed by the forced-filter pattern (a builder's tenant comes from the
  principal; a staff caller must name one — no fleet-wide answer on a forgotten
  param), builder-allowlisted, and deliberately not behind the observability 501
  guard: the join is a directory read and answers without a telemetry backend.
  The dashboard now fetches this map instead of re-deriving it, keeps its
  ownership pre-flight gates, gains `versionId` on metrics rows, and stops
  leaking the seam's `namespace` field through an untyped spread.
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

- 6b3e466: Two follow-ups on the version stamp (#1242). The `SUBSTRAT_` binding namespace
  is now refused at push by name, whatever type it claims — a vertical that could
  declare `SUBSTRAT_VERSION_ID` itself would collide with the injected binding or
  forge the stamp; the unforgeability the kernel-stamped envelope fields get for
  free, a binding channel has to be given at the sandbox contract. And
  `readHistory` surfaces the outbox `version` column on `historyEntry`
  (`version: string | null`) — from the column only, never the envelope, which
  stays deliberately version-free — so joining an event to the push that produced
  it goes through the sanctioned read helper instead of a hand-rolled SELECT.

## 0.99.0

### Minor Changes

- e398034: The push gate's verdict rides the push, so an ungated version is a recorded fact (#955).
  `substrat push` already refuses a layer-rule violation before anything is uploaded; what
  it found now travels beside the manifest as `origin.gate` — `passed`, `skipped`
  (`--skip-lint`), or `none` (no module code found) — and the platform stores it on the
  version, where the dashboard flags a `skipped`/`none` push as ungated. A version with no
  receipt at all (an older CLI, or a caller that bypassed the CLI and hit the deploy API
  directly) reads as ungated too, which is the honest default: the platform receives a
  built bundle, never the source the rules are written against, so the CLI's own check is
  the only gate there is and a version that cannot show a receipt was not checked by it.
  Self-reported like the rest of `origin` — a label and a policy hook, never proof.

  Nothing changes for a vertical that pushes clean: the receipt says `passed` and the
  dashboard stays quiet.

- 28a82c0: The entity model ships with a push, and the dashboard renders it (#1214). A vertical with
  a checked-in `model.json` (the artifact `pnpm lint:model` emits, #697) now carries it in
  the deploy manifest — metadata beside `envSpec` and `surfaces`, in no digest — and the
  dashboard's new Model tab renders the DEPLOYED version's model: the ER diagram, the entity
  cards, and the declared lifecycles (#844), for exactly the version the app runs.

  The rendering core moved out of the CLI into a new published package,
  `@substrat-run/model-view`: the pure `model.json → self-contained HTML` half of
  `substrat model view` (#756), with no `node:*` imports, so the CLI, the dashboard worker
  and the browser bundle all draw the same page from the same artifact. `substrat model
view` behaves exactly as before. Contracts gains `emittedModel` — the Zod twin of the
  `EmittedModel` interface — so the control plane re-parses the model at the trust boundary
  instead of trusting the CLI's serialization, and the control plane grows the matching
  owner-narrowed read: `GET /verticals/:slug/versions/:id/model`.

  A vertical with no `model.json` pushes exactly as before, and versions pushed by an older
  CLI stay readable — the tab shows an empty state pointing at the next push.

- d124e9a: The generated deploy workflow can no longer point prod at older code when its queue
  resumes out of order (#1216). GitHub serializes the `substrat-deploy-<slug>-prod`
  concurrency group but explicitly does not order it, so a run holding an older commit
  could resume after a newer one had already promoted — and because `substrat push`
  patch-bumps without reading the commit, prod would then serve the older code under a
  _higher_ version number, with nothing in the dashboard or admin log saying so.

  The workflow now splits the push from the pointer move and guards between them: the
  version is uploaded as before (findable, migrations rehearsed), and the promote runs
  only while the run still owns the release coordinate — the branch tip in trunk mode;
  in changesets mode, only while the tip's package.json still declares the pushed
  version, an exact equality: a later merge that keeps the version (a changeset landing)
  does not block the promote, and the skip happens only when the tip declares a
  _different_ version, whose own run then owns the pointer (a commit check there would
  leave a release pushed but never promoted). A superseded run skips the promote with a
  loud `::warning::` and exits green. The trade is deliberate: if
  that newer run then fails, the superseded merge landed with no promotion at all, and
  prod holds until the next green merge — prod never goes backwards, at the price that a
  merge may not promote. The guard reads the tip through the GitHub API with the default
  read-only token, right before the promote, so the race window is two commands rather
  than the length of a build.

  Existing repos pick this up the next time the workflow is regenerated — `substrat init
--ci github` for a trunk repo, `substrat init --ci github --release changesets` for a
  changesets repo (the flag is not remembered, and omitting it regenerates the trunk
  shape) — or the dashboard's one-click CI setup.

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

## 0.98.1

### Patch Changes

- 551d0cf: The generated deploy workflow gets three fixes, so every project scaffolded with
  `substrat init --ci github` (and every one the dashboard's one-click CI writes) gets them too.

  - **A read-only default `GITHUB_TOKEN`.** There was no workflow-level `permissions` block, so
    in a repository whose default is read/write, every job held write access to contents, issues
    and packages while none of them writes anything. `contents: read` at workflow scope; the
    `preview` job keeps elevating itself to `pull-requests: write` for its comment.
  - **Prod promotions are serialized, and none is dropped.** The deploy job had no concurrency
    group, so two merges landing together raced and the loser could point prod at the OLDER
    version — a channel takes whichever push finishes last, not whichever commit is newer. Queued
    rather than cancelled: a cancelled push can leave a version uploaded but never promoted. The
    group carries `queue: max`, because the default holds only one run pending — three merges
    landing together would evict the middle one, and that commit would never deploy at all. The
    comment says what that buys and what it does not: runs are serialized and none is dropped,
    but GitHub does not guarantee the order pending runs resume in, so two inverting still leaves
    prod on the older commit.
  - **`SUBSTRAT_TEST_SCOPE_ID` reaches bash through `env`.** It was interpolated into the script
    text, where shell syntax in the value would execute — beside a live `SUBSTRAT_SERVICE_TOKEN`.
    A repository variable is set by a maintainer rather than a stranger, which lowers the odds
    and not the rule.

## 0.98.0

### Minor Changes

- 05de166: Role assignment is now bounded by the assigner's own authority (K-21, membership.md §5.1). A principal may assign role `R` at node `N` only if they already hold every permission `R` carries at `N` — the rule that makes "assignment invents no authority" true rather than merely plausible. Without it the checkpoint that reviews role _definitions_ protected nothing: an `admin` assigning themselves `owner` widens no role, calls no `defineRole`, and appears in no permission diff.

  Module code asks `ctx.canAssign(roleKey)`, which answers `{ covered, missing }` — the missing keys, because that is the refusal a person can act on. It is a bound and not a permission check: the operation still opens with its own `assertAllowed(await ctx.check(…))`, which answers _may you manage members at all_ where this answers _may you confer this much_. Removal takes the same bound, since a junior admin who can strip a role they could not have granted can lock an owner out of their own tenant.

  Underneath, `PermissionChecker` gains `covers(subject, required, node)` — one resolution of the subject's effective set compared against the role, rather than N walks of the same tuples for an N-permission role. It is narrowing-aware, which is the load-bearing part: only authority held at the node counts, so an entity-narrowed grant does not satisfy the bound for the unnarrowed permission — otherwise sharing one record would launder into authority over every record by way of assignment. Membership still expands, because authority held through an org is authority that can be conferred. Both adapters implement it and a contract suite holds them to the same eight answers.

### Patch Changes

- 07203fb: Two production defects in the MCP surface, both found by probing the live endpoint rather than by any test, and both invisible to a test suite by construction.

  **A 401 carried no `WWW-Authenticate`.** The challenge was attached to a prepared response and thrown as an `HTTPException`, relying on `problemResponse` handing it back untouched. In a workspace that works; in a pushed BUNDLE it did not, because `err instanceof HTTPException` compares against whichever copy of `hono/http-exception` the bundler gave each package — two copies, and the check is false for a genuine exception. The prepared response was discarded and the document rebuilt from an exception carrying no message, which is exactly what production served: a 401 with an empty `detail` and no challenge, so no client could ever start its authorization flow. The handler now returns the response it built instead of routing it through an error path, reads a status structurally rather than by `instanceof`, and normalises a foreign exception before rendering. `problemResponse` recognises an attached response structurally too, so every route that attaches a redirect or a challenge keeps the guarantee its documentation makes.

  The same `instanceof` also decided whether a 401 from an operation travelled on as a transport failure or was swallowed into an in-band tool result — the inverse bug, reporting "who are you" as something an agent should work around.

  **The RFC 9728 document was never served.** It mounts at `/.well-known/oauth-protected-resource/*` because the spec requires the origin root, and a pushed vertical's manifest listed only its own prefixes in `runWorkerFirst` — so Cloudflare's asset layer answered from the edge with `index.html` and the worker was never invoked. A correctly registered route, unreachable, failing one layer below the code where no lint or test can see it. The platform now routes `.well-known` worker-first whatever a vertical declared (`PLATFORM_WORKER_FIRST_PREFIXES`): a `.well-known` URI is a protocol surface, never an app asset. A vertical that mounts nothing there is unaffected — its own catch-all answers the 404 the asset layer would have.

## 0.97.0

### Minor Changes

- 9fcfebc: A vertical now serves an MCP endpoint, and writes nothing to get it. `mountOperations` renders the operations it is already mounting a third way — REST, OpenAPI, and now one MCP tool per operation at `${basePath}/mcp` — dispatching through the same `resolveStub` and the same permission checks. `http` is the declaration: an operation that faces the network is a tool, one that does not is not, and there is no `mcp: true` to restate a fact the route already carries. Descriptions come from `summary`, input schemas from the declared Zod object, and read-only/destructive hints from the method.

  It defaults on because it adds no reachability: every tool is a route that already existed, behind the same bearer verification and the same `assertAllowed(ctx.check(…))`. What that buys is a split a hand-rolled server usually gets wrong — authentication stays transport-level, so an anonymous call is an HTTP 401 that starts a client's authorization flow, while authorization is in-band, so a refused permission is a readable tool error the agent can work around rather than a broken session. A paged read's tool schema names `limit`/`cursor`/`order`/`sort` explicitly, since an MCP call has no query string to carry them and a list that looks unpaged is read as a whole table.

  The one knob is optional and per operation: `mcp: false` keeps a machine-facing route — a connector's return path, a relay's ingest, a widget service's surface — out of the tool list, and `mcp: { description }` says more than an API-document summary where tool selection needs it. A new vertical writes neither. `mountOperations(…, { mcp: false })` turns the endpoint off entirely.

  The endpoint also publishes RFC 9728 protected-resource metadata, so a client that gets a 401 can find out where to authenticate instead of being handed a token by hand: the challenge names a `.well-known/oauth-protected-resource` document, and the document names the issuer. That one fact cannot be derived — a hosted vertical's issuer is per-scope configuration, one serving script answering for many installs — so it is the single line of wiring, resolved per request, and `authorizationServersOf` in `@substrat-run/vertical-auth` builds it from an instance's resolved config. Omit it and the endpoint still works with a bare `Bearer` challenge; a challenge is never pointed at a document that is not served. Client registration stays out: how a client gets a `client_id` is the authorization server's question, not a resource server's.

## 0.96.0

### Minor Changes

- db5a3da: A push now repairs its own installs. A scope records which version its provision hook last ran against (`provisionedVersionId`), and the platform sweep re-runs the provision for any scope serving code that hook has never seen — so a vertical that starts minting a new service principal reaches the installs that predate it, instead of failing on them forever. `HostAdmin.markScopeProvisioned` is the receipt; both adapters carry it and the contract suite holds them to the same behaviour.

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

## 0.95.0

### Minor Changes

- 7bf77df: The generated deploy workflow now gates the push. Between the build and `substrat push` it
  runs whichever of `typecheck`, `test` and `lint:boundaries` the deployed package declares — the
  three a scaffolded project ships with — from that package's own directory. A non-zero exit
  fails the job before anything is uploaded.

  Only the package's own scripts, never the repo root's: the build step ahead of it builds the
  vertical's dependency closure and nothing more, so a root script is free to need a tool the job
  never built. A monorepo package that wants the layer rules gated declares them itself,
  `"lint:boundaries": "substrat-boundary-lint"` beside a devDependency on
  `@substrat-run/boundary-lint`.

  Outside the Substrat monorepo the hosted push path is the only path there is, so this is the
  first place the layer rules, the type checker and the suite actually run for a project. A repo
  that declares none of the three still deploys — the workflow is regenerated into projects that
  predate the gate — but the run reports itself as ungated rather than passing quietly.

### Patch Changes

- f065a84: `substrat init --ci github` now pins `actions/checkout@v7` and
  `actions/setup-node@v6` instead of `@v4` of both, and passes
  `persist-credentials: false` to the checkout. A scaffolded project no longer
  arrives on action majors two releases behind, and the workflow token no longer
  sits in `.git/config` while the job installs and builds — nothing in the
  generated workflow speaks git over the network after the checkout.

## 0.94.0

### Minor Changes

- c9f3bac: One hostname module. `parseHostname`, `withLabel`, `isPlatformHost`,
  `parsePlatformBaseDomains`, `RESERVED_LABEL_SEPARATOR` and
  `DEFAULT_PLATFORM_BASE_DOMAIN` now live in `@substrat-run/contracts`, and the seven
  sites that each restated `host.split('.')` and their own idea of "a platform host"
  call them instead. Both were load-bearing guards, not conveniences: the first-label
  convention is what makes a derived name a sibling in the same zone, and the `--`
  reservation is what keeps a tenant's own label from colliding with one.

  Behaviour is unchanged at the six call sites that only restated the parse. The seventh
  changes, deliberately: a **preview mint** off a base hostname with no dot used to build
  `<label>--<tag>.` and bind that, and now returns a 400 saying the hostname is not one a
  preview can be minted beside. Deriving a name from something that is not a hostname was
  never a success. For the same reason, the four sites that guarded with
  `hostname.includes('.')` now guard on the parse itself — `.example.com` and a bare `.`
  both pass an `includes` check and are both rejected by `parseHostname`.

- e6dbb7b: **Non-additive: five list operations now answer a page instead of an array.**
  `invites/list`, `metering/list-meters`, `metering/list-entries`,
  `metering/list-periods` and `metering/period-lines` each declared a single entity as
  `output` while their handler returned an unbounded array — so the gate that refuses a
  bare list never saw one, and the OpenAPI document and the generated client both
  described one object where the runtime sent every row. Each now declares `paged` and
  returns `Page<T>`; a caller takes `.entries` and walks `nextCursor`.

  The **in-scope** functions (`listInvites`, `listMeters`, `listEntries`, `listPeriods`,
  `periodLines`) are unchanged and still return arrays — a vertical composing one inside
  its own transaction is folding it, not rendering a table. `listInvites` does now order
  by `id` (a ULID, so the same "newest first") rather than by `created_at`, which is not
  unique and cannot carry a keyset cursor.

  `@substrat-run/contracts` gains `pageOverFold` and `CURSOR_FIELD_SEPARATOR` — the
  handler-composed paging helper `engines/absence` had written locally, now shared rather
  than copied into two more engines.

- 568ba88: The engine seam helpers now have one home. `returns(schema, surface, value)` and
  `columnsOf(schema)` — the pair that parses a value on its way out of an engine and
  derives a SELECT list from the published schema — are exported from
  `@substrat-run/contracts` as `engineSeam(name)`, and an engine binds them to its own
  name in a line. Four engines carried byte-identical copies of the implementation,
  differing only in the name each put into a seam failure. Behaviour is unchanged,
  including the message a seam refusal carries.
- 35147a9: The model runtime is bound only for a vertical that declares it (#1054). `substrat.usesModels` in package.json travels with the version, like `outbound` and `sendsEmail`, and the control plane binds `env.AI` only when the platform allows it AND the version asked — so the capability appears in a manifest diff a human reads at admit, rather than being granted to every pushed script. `ModelHost.status()` now applies exactly `createModel()`'s rule: only a row declaring a binding transport is credential-free, so a direct row's factory no longer reports a keyless provider as configured.

### Patch Changes

- 692cb92: An expiry written with a UTC offset no longer outlives itself. `Instant` accepts an
  offset on the wire and now normalises it to the equivalent `Z` text at the parse, so
  the lexicographic comparison every expiry check uses agrees with chronological order —
  a grant that expired an hour ago is refused whichever zone it was written in.

## 0.93.0

### Minor Changes

- 722c2cc: The platform's model host (#1054, step 2). `@substrat-run/vertical-host/model` exports `createModelHost({ env, factories, guard, record })`: resolve a `provider:model` against platform-held credentials, consult the host's policy before the bytes go out, run the call, and produce one `ModelUsageLine` — token counts as the provider reported them (`reported: false` when it reported none, never an estimate), list price from the rate card on our side, attributed with the five fixed keys — handed to the host's ledger. Provider-neutral by construction; it lives around operations, never inside a scope's transaction. Contracts gains `modelAttribution` and `modelUsageLine`, the shared vocabulary the control plane will parse at the drain.
- df4ffd1: Meter 3, for model usage (#1054, step 3). A vertical's model host raises each `ModelUsageLine` as a `model-usage` platform intent; the control plane's drain records it in the directory's `_substrat_model_usage` ledger, idempotent on the intent id (a replayed drain writes nothing twice) and refusing a line attributed to any tenant, scope or vertical other than the one being drained. `HostAdmin` gains `recordModelUsage`, `listModelUsage` and `summarizeModelUsage`; the fold (`foldModelUsage`) is the kernel's, so both adapters quote one number — list price summed exactly, the platform's margin (`MODEL_MARGIN_PERCENT`, default 20, applied at read time) beside it, unpriced calls counted rather than folded in as $0. `GET /model-usage` and `GET /model-usage/summary` serve it; the console's Meters view shows it beside meters 1 and 2.

## 0.92.1

## 0.92.0

### Minor Changes

- 7843c4f: The client half of a request, normalised once. `@substrat-run/contracts` gains `ClientContext` — the browser, OS and device kind parsed out of the `User-Agent` (`parseUserAgent`), the preferred language, and a geo (country, region, city, timezone, continent) — plus `clientContextOf(headers, geo?)` to build one from the headers every host has. `@substrat-run/adapter-cloudflare` gains `cloudflareClientContext(request)` / `cloudflareGeo(cf)`, the one place `request.cf` is read: Cloudflare's `T1`/`XX` country sentinels become null, the region is the name rather than the code, and latitude, longitude and postal code are not carried. No IP address in either.

  ticket0 stores it: `ticket0/widget-start` takes an optional `client`, the widget surface supplies it from the request (the worker via the Cloudflare adapter, the dev server from headers alone), `ticket0_widget_openings` and `ticket0_widget_sessions` each grow the same eleven nullable columns for it (the opening records them, the first message carries them onto the session), and a new staff read `ticket0/widget-session` (`GET /conversations/{id}/widget-session`, `conversation:read`) returns the latest session minus its token hash. The inbox rail shows it as "Safari 17 on iOS · Stockholm, Sweden · 03:12 their time".

## 0.91.1

## 0.91.0

### Minor Changes

- 75bd27c: The owner seat is claimed by whoever signs in first — for fifteen minutes, and then by a claim link (#925)

  A hosted vertical's owner seat is minted empty at provision and bound to a human by the first
  verified subject to arrive. That is the right trade in the install flow, where the installer
  opens the app seconds later. It was the wrong trade everywhere else: the window was unbounded
  in time and in audience, so a CI-deployed instance whose issuer had open sign-up sat as a seat
  anyone could take, indefinitely — and nothing anywhere said it was open. A re-provision made
  it worse: `INSERT OR REPLACE` re-minted the pending seat on every reconcile, so a sweep could
  hand a claimed desk's ownership to the next stranger to sign in.

  **`@substrat-run/vertical-auth`** — the rules now live in `owner-seat.ts`, unit-tested over a
  real SQLite. The first-sign-in claim closes `FIRST_SIGN_IN_WINDOW_MS` (15 min) after provision;
  a seat from before the column existed reads as closed. The seat then stays pending — `needsSetup`
  keeps saying so, and the new `ownerSeat` says _why_ — until a claim binds it. `mintOwnerClaim` /
  `claimOwner` are the claim link (only the token's hash is stored; minting again retires the
  earlier link), and `mintOwnerClaimLink` does token + hash + URL in one call. A re-provision
  keeps the window it has and never re-opens a claimed seat.

  **`@substrat-run/vertical-host`** — two flavored routes, `GET /internal/owner-seat` and
  `POST /internal/owner-claim`, over the `ownerSeat` / `mintOwnerClaim` hooks (501 without them),
  parsed on the way out as well as in. **`@substrat-run/contracts`** — the `ownerSeat` and
  `ownerClaimLink` shapes. **`@substrat-run/control-plane-api`** — `GET …/owner-seat` and
  `POST …/owner-claim` per scope, with the link's origin taken from the platform's own hostname
  directory (canonical `app` first), never from a body.

  **Dashboard** — an _Owner seat_ card on the app's Overview: claimed, unclaimed with the window
  still open (pulsing — open it now), or unclaimed and closed, with a _Get claim link_ button.
  The link is shown once and stored nowhere.

  **The four verticals on vertical-auth** (callout, meridian, manyfold, ticket0) — `/api/me`'s
  `needs-setup` answer now carries `firstSignInOpen`, the SPAs say which way in applies instead
  of offering a sign-in that binds nobody, and `?claim=<token>` → `POST /api/claim-owner` is the
  counterpart of the invite flow.

  Not built: binding from the projected identity links (#406). The dashboard links identities
  under the platform's own pool, and a hosted app's issuer is always an external one or a team
  Auth Server — so no link would ever match, and matching on `sub` alone would be the cross-pool
  bind the issue warns against.

## 0.90.1

### Patch Changes

- 7b50231: The generated deploy workflow builds a monorepo vertical's workspace dependencies before pushing. `pnpm install` only links a sibling package, and its `exports` point at a `dist/` a fresh checkout does not have — so the first hosted push of an in-repo vertical died in wrangler's bundle with `Could not resolve "@substrat-run/contracts"`. A monorepo workflow (`--path`) now carries a `Build workspace dependencies` step in both jobs: pnpm builds exactly the closure the package imports (`--filter "{dir}^..."`), yarn/npm build every workspace with a build script. A single-package repo is unchanged — it depends on published packages.

## 0.90.0

### Minor Changes

- ec1f8e8: The last three packages declare their operation surface, so no entity-check claim is a grep

  #865 asked for the entity-check conformance kit to reach fourteen packages, and #891 split
  out the half where the recipe did not apply: a package with no declared operation registry
  has nothing to convert. #891 closed five of them. These are the last three.

  `engines/invites`, `engines/metering` and `demos/manyfold` each gain a declared operation
  surface (`src/operations.ts`, plus an entity registry for metering and a `schemas.ts` for
  manyfold), and their node-only assessment moves from `nodeOnlySuite` to
  `declaredNodeOnlySuite`. The difference is what the claim is made OF:

  - **Before:** a tripwire over the module's own source — no two-argument `ctx.check(perm,
ref)` appears in it. Lexical. It proves an absence rather than a behaviour, and a check
    assembled through a helper or across lines is invisible to it.
  - **After:** `planEntityCheckCoverage` reads the declaration the same way the conformance
    kit does, and the claim is that the plan is empty. Exact. It goes red when an operation
    DECLARES a narrowed check, not when someone happens to spell one on one line.

  Each also gains the assertion that is easy to leave out — every operation still says what
  it checks, because an ungated operation produces an empty plan too. `invites/accept` is
  the one operation in the three that genuinely checks nothing (the invitation itself is the
  authority) and it now declares `narrows` with the reason, so the exception is written down
  rather than indistinguishable from an oversight.

  That exception needed one new word to state. `narrows.checks: []` already meant "no key of
  MINE is walked", which is also true of a walk over a composed engine's key — Callout's
  portal walk checks `workorder:read`, and a vertical restating another module's permissions
  is the defect the empty list exists to avoid. So a genuinely ungated operation adds
  `narrows.unchecked: true`, and the conformance receipt counts it on its own row instead of
  reporting "1 per-entity proof walk" under a header counting zero narrowed checks.

  Two consequences beyond the assessment: the host now parses these operations' inputs at
  the door (#893) from the same schemas the handlers already parsed, and a vertical
  composing invites or metering can declare an operation returning their shapes without
  transcribing them.

  `nodeOnlySuite` stays exported for a module that has not declared yet — a vertical
  mid-build, a module outside this workspace — with its header corrected: no package in this
  repo needs it any more.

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

## 0.89.0

### Minor Changes

- c601b68: An entity's history is a read the kernel owns

  Reading `_substrat_outbox` for one entity is a sanctioned projection — rule 3 bans writes
  to the spine, not reads, because "show me the history of this thing" has no other source.
  What was missing was a supported SHAPE, and five demos wrote the query by hand in its
  absence. They did not agree, and the disagreements were not cosmetic.

  | Demo               | Order                | Cursor        |
  | ------------------ | -------------------- | ------------- |
  | callout, handlebar | `rowid`              | `rowid`       |
  | meridian, rally    | `occurred_at, rowid` | `occurred_at` |
  | manyfold           | `rowid`              | _(unpaged)_   |

  **Meridian's and rally's paging dropped events.** The step was `occurred_at > ?`, so every
  row sharing the last one's timestamp was skipped — and sharing it is the norm, not a rare
  tie: `ctx.now()` is stable for a whole invocation (#812), so every event one operation
  emits carries the identical instant. A page boundary inside them lost the rest, and no
  test would have caught it.

  ```ts
  import { readTimeline } from "@substrat-run/kernel";

  assertAllowed(await ctx.check(WO.read, entity)); // the caller checks. always
  return readTimeline(ctx, entity, input); // { entries, nextCursor }
  ```

  Each entry is `{ id, type, occurredAt, actor }`, and two of those four are not what the
  hand-written `SELECT` was getting:

  - **`actor` is the union, decoded.** The column stores `JSON.stringify(actor)` over
    `PrincipalId | { system } | { connection }`, so a principal is stored _with its quotes_.
    `SELECT actor` returns a string that looks usable and is not; the obvious repair — trim
    the quotes — then breaks on a system actor. An agent building a timeline hit this as a
    real bug and had to read the adapter source to find it.
  - **`id` is the entity's version at that point** (#901) — the token `ctx.versionOf`
    returns and `If-Match` compares (#129), so listing the history, naming a version and
    refusing a stale write stop being three vocabularies. It is therefore the cursor:
    `ORDER BY id` is creation order because `ulid()` is monotonic, and `OUTBOX_ENTITY_INDEX`
    makes the walk a seek with no new DDL. A `rowid` cursor could use neither, and does not
    survive a restore.

  `readHistory` is the same walk with what a history VIEW needs — `payload`, `authorization`
  (which permission, and which grant), `piiClass`/`subjectId`. Two nullables there are facts
  rather than gaps: **`payload` is null after an erasure**, because a shred keeps the
  envelope and destroys what was said, so a history correctly degrades to "someone changed
  this, then"; and `authorization` is null when the row predates it being recorded, which is
  not the same as having checked nothing.

  Neither read checks a permission, deliberately. A helper that gated itself would be a
  second, invisible policy surface; one that gated itself on nothing would be an unchecked
  path into every event in the scope. Both are worse than the one line at the call site.

  Also fixed on the way: Callout's and Handlebar's hand-mounted timeline routes never applied
  the page projection `mountOperations` does for declared routes, so since these operations
  became paged (#811) they answered `{ entries, nextCursor }` to an app that typed the body
  as an array and called `.map` on it. The scenarios invoke the operation and never the
  route, so nothing saw it. Both now emit the `Link` continuation and both apps WALK it —
  reading only the body is how a history strip silently stops at twenty events, which an
  order reaches in a working week — and a route-level test drives more events than one page
  fits over real HTTP, since that is the only layer where the truncation exists.

  Both adapters are held to all of it by a new contract suite.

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

## 0.88.0

### Minor Changes

- e401927: A narrowed check may name several entity types, and the schema says which

  Three timeline operations took `entityType: z.string()` and narrowed to whatever the caller
  named, while `{ key, entity, idFrom }` holds one fixed type. #889 declared `entity: 'workorder'`
  on two of them — accurate to the app, narrower than the operation — and filed #890 asking whether
  the answer was a new `entityFrom` field or simply a bounded input.

  **It is both, and the reason is a caller the issue did not know about.** Every call site in the
  app, the routes and the portal beats passes one constant, so the cheap answer looked complete:
  pin `z.literal('workorder')` and the declaration becomes exact. It isn't complete — Callout's
  §12 and Handlebar's counter-signature beat read a **protocol's** spine rows through the same
  operation. Two admissible types, then, not one, and the literal turned both scenarios red on
  first run, which is how the second type was found at all.

  - `entityFrom: 'entityType'` names the input field carrying the type, beside `idFrom` naming the
    one carrying the id. It is an alternative to `entity`, not an addition — one type or a field
    that names several.
  - **The admissible types are not listed in the declaration.** They are read off that field's own
    schema (`z.enum(['workorder', 'protocol'])`), so the set exists once. #890's own worry about
    `entityFrom` was that the kit would need a caller-written list, and a list a caller writes goes
    stale; reading the schema is what avoids it.
  - An open `z.string()` behind `entityFrom` is reported **uncovered with a reason**, never guessed
    at. `protocol/list-for-entity` is that shape and stays as it is — an engine cannot know its
    callers' nouns, which is the separate half of #890 (see the follow-up issue).

  **What the kit does with it.** An `entityFrom` operation is driven **once per admissible type**,
  so Callout's timeline now runs its pair over a work order _and_ over a protocol — 2 new generated
  tests per vertical, all passing, so the handlers were honouring both all along. The kit also reads
  a single-valued literal off the schema rather than being handed it: the three fixtures each
  restated their constant in `inputs`, a second copy that could disagree with the declaration, and
  Handlebar's was quietly deciding that only repairs got tested.

  Meridian's `hr/timeline` is the one-type case and keeps `entity: 'employee'`, with
  `z.literal('employee')` where the open string was.

  **Surface note, stated because it is a narrowing:** the three timelines now refuse an entity type
  they used to accept and answer with a validation error rather than a permission denial. No caller
  in the repo passes anything else, and the portal is unaffected — a portal customer reads her
  order's timeline as `entityType: 'workorder'` and her grant on the CUSTOMER reaches it through the
  parent walk (`workorder → facility → customer`), which is what makes the portal work. Meridian's
  `openapi.json` records the narrowing as `"const": "employee"`.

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

- d4c66ac: An engine declares a check narrowed to a ref the caller owns, and absence's are driven

  `engines/absence` narrows six checks to `subject: EntityRef`, and until now they were
  **undeclarable rather than undeclared** — two separate problems that had to be fixed in order.
  The format could not hold them: a narrowed check named `entity: '<a type from a declared
registry>'`, and absence narrows to Meridian's `employee`, which appears in no registry absence
  can see. #890's `entityFrom` did not reach it either — it changes where the type name comes
  from, not that it has to be a name someone declared.

  `refFrom` names the input field carrying the whole `EntityRef`. One field, both halves: the type
  travels with the id, so there is nothing left for `entity` or `idFrom` to say, and declaring
  either alongside is a compile error. A dotted path reaches one level in, for absence's `request`,
  where the erasure key rides beside the ref in `subject: { ref, dataSubjectId }`.

  **The kit drives these, and the harness plays the vertical.** A suite declares `refEntityType` —
  absence's names `employee`, a noun the engine has never heard of — and `createEntity` mints a bare
  ULID without writing a row anywhere, because a subject ref is exactly that: an opaque pointer the
  vertical owns. A grant resolves against a ref whether or not any table on the engine's side knows
  it, which is what makes the engine's indifference to the noun testable rather than merely stated.
  Without a `refEntityType` the operations are reported uncovered, never skipped.

  Driven rather than argued — `absence/balance` mutated to check the node:

  ```
  × absence/balance — absence:read on employee, ref from 'subject'
    → denied a principal holding absence:read on the very employee it was invoked against
      — the handler is checking the node, not the entity
  ```

  ## engines/absence declares its operation surface

  All eleven, in `src/operations.ts`, with `src/schemas.ts` carrying the shapes — the last of #891's
  five packages. Four checks declare `refFrom` and are driven (`request`, `balance`, `availability`,
  `list-entries`); all four were already honoured.

  **The other two narrowed checks declare node keys, and that is the finding worth reading.**
  `cancel` has two authorities and the narrowed one reads its ref off the STORED request, so there
  is no field to name; `list-requests` narrows only when the caller supplies a subject, and a
  `refFrom` on an optional field would claim a narrowing that a caller omitting it never gets. Both
  are stated in `operations.ts` rather than left to be inferred, and both are the shapes #892 already
  met in Meridian and Shop.

  **Breaking at the operation seam:** three list reads now answer `Page<T>` (#811). Meridian composes
  this engine by CALL — `requestAbsence`, `balanceAsOf`, `listEntries` — and those in-scope functions
  are unchanged, so no consumer moves. **No migration:** `absenceEntities` declares one entity, the
  ledger and the request book are rows rather than registry entities, and the leave-type read answers
  a projection — so `paged.over` has nothing to name and no list index is provisioned. The ledger's
  cursor is the `(effectiveDate, id)` pair, because `effective_date` is caller-supplied and an accrual
  dated last year may be written today; the walk is driven in a test rather than asserted as a string.

  ## engine-protocol says what it actually does

  `protocol/list-for-entity` declared `narrows`, which describes a per-row proof walk. It checks ONE
  parent and then queries. It now declares `entityFrom`, which is true, and the kit reports it
  **uncovered with a reason** — the type comes from an open `z.string()`, since an engine cannot
  enumerate its callers' nouns. That is a louder outcome than being out of scope, and it is the
  honest one: a real narrowed check that nothing is driving.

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

- b3c362d: contracts: a parse failure carries its fields across the ScopeDO hop

  `PROBLEM_EXTENSIONS.validation_failed` has always declared an `errors` member, and
  `validationIssuesFrom` has always existed to build it. Nothing populated it on the way
  out, so field-level issues survived only as JSON **inside the message string** and every
  vertical that wanted them wrote the same `fromZod()` that re-parses that string (#831).

  **#893 is what made this load-bearing rather than cosmetic.** The host now parses a
  declared operation input at the scope door, so the two adapters lose the answer
  differently:

  - under `adapter-sqlite` the refusal throws in-process and the `ZodError` arrives with
    `issues` intact;
  - under `adapter-cloudflare` it is raised _inside_ the ScopeDO and crosses the hop, where
    a throw carries only its message. `toWireFailure` copied `SubstratError.extensions` —
    which a `ZodError` does not have — so the field list was dropped at the one seam it had
    to cross.

  Structured in a scenario test and bare in production is the worst of the two available
  failures, and it is the shape that hides: the code was right (`validation_failed`), the
  status was right (400), and only the half a client actually acts on was missing.

  - **`toWireFailure` maps `issues` onto the declared `errors` extension**, so
    `fromWireFailure` → `toProblem` round-trips a parse failure with its fields on both
    substrates. A throw that already carries `errors` is left alone.
  - **`toProblem` reads a parse failure by SHAPE, not `instanceof`** — the doctrine
    `errorCodeOf` and `vertical-host`'s `isParseFailure` already follow, for the reason
    this module states about two copies of a library in one build. `instanceof z.ZodError`
    silently produced a fieldless body for a duplicate zod copy.
  - **A parse failure gets the canonical `detail`** on both paths rather than the throw's
    own message. A raw `ZodError` stringifies its whole issue list into `message`; echoing
    that beside a parsed `errors` array publishes the same thing twice, in exactly the shape
    this change exists to stop clients re-parsing.

            **Scoped to parse failures, and the `errors` list is what identifies one.**
            `validation_failed` is also raised semantically — `endDate precedes startDate`
            (`engines/absence`), `invalid interval` (`engines/booking`), `at most one party may

        sign as primary` (`engines/protocol`) — where the sentence _is_ the information and no

    field list exists to put in its place. Those keep their own message, unchanged, and a
    test pins it: a canonical detail applied to all of `validation_failed` would have
    deleted seventeen useful messages across four engines to standardise a body that had
    nothing else to say.

  **The test is in `inputParseContractSuite`, not only in `contracts`.** A round-trip unit
  test passes on either adapter; it is the suite that already runs on both which can say the
  two agree. Checked by neutralising the fix: the new case is red on `adapter-cloudflare`
  and green on `adapter-sqlite` — the asymmetry, reproduced before it was closed.

  `CODE_BY_ERROR_NAME`'s comment recorded the loss as accepted (_"a parse failure crossing
  the hop loses its `issues` array"_); it now records why the `ZodError` row still earns its
  place — a prototype-less arrival, a structured clone, the legacy pre-envelope RPC path —
  rather than a loss that no longer happens.

  Not in scope: transports emitting `problem+json`. `toProblem` still has no production
  caller, `mountOperations` still decides status and not shape by design, and every vertical
  still hand-rolls its own `onError`. That is phase 4 of the error-model rollout
  (`docs/rfc/error-model.md` §5) and its own reviewable diff. What changes here is that a
  caller reaching for `toProblem` now gets the fields on every substrate instead of one.

## 0.87.0

### Minor Changes

- b2dac1e: `manifestOperations` gains `checksDeclaredElsewhere` — a vertical can name the engine keys it enforces

  A vertical composing an engine is gated by the engine's permission keys as well as its own.
  Until now it had no way to say so: every key an operation checked was derived into that
  module's own manifest `permissions` list, so declaring `workorder:read` on a vertical
  operation meant two modules declaring one key, with two descriptions free to drift apart.

  The available alternative was to name a key the operation does not actually check, and
  Callout took it — `callout/timeline` declared `customer:manage` at the node while the
  handler enforced `workorder:read` on the entity. A `technician` holds `workorder:read` and
  not `customer:manage`, so the generated permission snapshot said a technician could not read
  a timeline that a technician could read every time.

  ```ts
  manifestOperations(calloutOperations, {
    permissions: { "customer:manage": "…", "facility:manage": "…" },
    checksDeclaredElsewhere: {
      "workorder:read": "@substrat-run/engine-workorder",
    },
  });
  ```

  Listed, never inferred, and true in both directions: an unlisted key is still an error, an
  entry naming a key no operation checks is an error (a stale exemption reads as a dependency
  that is still there), and a key both described here and declared elsewhere is an error
  (one module owns a key, and its description belongs with it).

## 0.86.0

## 0.85.0

## 0.84.0

### Minor Changes

- 716a9df: An entity's state machine is declared in the model (#844).

  Six entities across four engines and two demos carry a `status` enum, and every one of
  them described its transitions a second time — as hand-written guards in operation bodies,
  held to the enum by nothing. `engine-workorder` restated the machine at six call sites;
  `engine-booking` does not even hold the state _set_ in one place, writing its seven values
  out twice as two independent `z.enum` literals.

  `defineLifecycles(entities, operations)` is that machine, declared once. The compiler
  checks it against both things it names: a state the column cannot hold, a value the column
  _can_ hold with no state declared for it, an edge to nowhere, or an operation the module
  does not declare are all refused. `assertTransition` replaces the hand-written guards and
  throws the platform's own `conflict` with `reason: 'invalid_transition'`.

  **What it deliberately cannot say.** No actions, no effects, no `context`, no parallel
  regions, no timers, no expression language. An edge names the operation that performs it
  and stops; the operation keeps its body. Durable execution stays where it is. Guards stay
  in the manifest where K-38 put them — every edge names its operation, so the emitters
  _join_ guards onto edges rather than making anyone declare them twice.

  Two things this unblocks. `extensible` is K-17's `extensibleStates`, which kernel-design
  §7.5 has specified since July while `substates` appeared in zero `.ts` files — there was no
  state-machine declaration for the mark to live on. And a widened state machine now lands in
  a reviewed artifact: `pnpm lint:model` emits the machine into `model.json` (now including
  `engines/*` that opt in via `src/model.ts`), and CI re-emits with `--check`, so a
  redirected edge has to appear in a PR diff the way a widened role already does.

  `model-emit` gains `emitXState`, a one-way render to an XState v5 config — for diagrams,
  and as a test oracle, with `xstate` never leaving devDependencies.

  `engines/workorder` is the adopter, behaviour unchanged. Booking, protocol, invoicing,
  manyfold and shop are the queue.

  This **reverses a published position** (K-40): `apps/docs/concepts/model.md` listed state
  machines under _Prose_ and said _"if you find yourself inventing a way to declare a state
  transition, the boundary has slipped."_ The boundary had not been holding — it was being
  redrawn at every call site.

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

## 0.82.0

### Minor Changes

- 885ccf8: A read's query string is documented, and a GET no longer claims to take a body (#830).

  `buildOpenApiDocument` emitted `requestBody` for every operation declaring an input,
  whatever the verb. On a `GET` that describes a call nobody can make — `mountOperations`
  never reads a body there — and it left the fields that _do_ work undocumented. A paged
  list came out like this:

  ```
  /api/customers (GET)
    parameters:  limit, cursor, order
    requestBody: limit, cursor, q, status, customerType, costCentreId
  ```

  `limit`/`cursor` documented twice (the wart #823 acknowledged), and `q`, `status`,
  `customerType`, `costCentreId` documented **only** as JSON body properties — so a client
  generated from the document could not discover the filters at all, and `?q=…&limit=100`,
  the convention that actually works, appeared nowhere.

  The split is not new vocabulary: the router already decides it, and decides it by verb —
  `takesBody = POST | PUT | PATCH`, everything else reads `c.req.query()`. The builder now
  mirrors that rule, so the document and the router describe one surface, which is the point
  of deriving both from the same model.

  - `GET`/`DELETE` inputs are emitted as **query parameters**, with each field's schema and
    its required-ness, and no `requestBody`.
  - A field already named as a path parameter, or by the paged trio the platform writes, is
    not restated — which closes the double-documented `limit`/`cursor` as a side effect. The
    platform's own `limit` survives, so the documented bounds are the real ones rather than
    the operation's bare `z.number()`.
  - A single-valued literal is **omitted**: the route pins it and overrides whatever arrived,
    so documenting it would invite a client to send a value that cannot matter.
  - Writes are untouched — body as before, no query parameters.

  Sharpest on a search route (#827): with no path parameters and no `paged`, `parameters` was
  previously _empty_, so `GET /items/search` documented its `q` as a JSON body and nothing
  else. `demos/todo`'s two search routes are the visible fix in the re-emitted artifacts.

- 31ab573: A page's walk moves to response headers, so adopting paging breaks no client (#829).

  `paged` (#811 / #823) wrapped a list read's response body: `[…]` — or a vertical's own
  `{ customers: […] }` — became `{ entries: […], nextCursor }`. That renames a live
  endpoint's contract, and a vertical publishing a REST API has no way to soften it: no
  "serve both for one release", no version to hang a transition on, nothing in the emitted
  document marking the change as breaking. So the rational move for anyone with API
  consumers was **not to adopt**, which is the opposite of what an unbounded list read
  deserves — and for the list reads whose published shape was a bare array it could not be
  softened at all, because a body cannot be an array and an object at once.

  The body is now the entries, and the walk rides in headers:

  ```http
  GET /api/customers?limit=20&status=active

  200 OK
  Link: <https://api…/customers?limit=20&status=active&cursor=01J9A…>; rel="next"
  X-Total-Count: 340

  [ … ]
  ```

  `Link` is RFC 8288 — the header GitHub serves — and it hands the client a URL to **follow**
  rather than one to assemble, so the filters and page size travel with it. Its absence is
  how a walk ends. Deliberately not `Content-Range: items 0-19/340`: that describes an offset
  window, and keyset paging does not know its offset — that ignorance is what keeps it
  correct while rows are being written, so a start index would be a number we invented.

  **Inside the platform a page is still a value.** `stub.invoke` returns `Page<T>` exactly as
  before — an operation is transport-agnostic, and a test, a seed or another operation has no
  HTTP response to read a header off. This is a projection at the wire, applied by
  `mountOperations`; handlers, `pageOf`/`countedPageOf` and the `paged` declaration are all
  unchanged. A vertical supplying its own `respond` receives the whole `Page` and keeps
  deciding its own body.

  New in `@substrat-run/contracts`: `nextPageLink`, `isPage`, `PAGE_LINK_HEADER`,
  `PAGE_TOTAL_HEADER`, `PAGE_EXPOSED_HEADERS`. The emitted OpenAPI documents the response as
  an array of the declared entry plus both headers, so the walk is discoverable where a
  client generator looks.

  **One caveat this choice creates:** a browser client on a different origin cannot read
  `Link` or `X-Total-Count` unless the server lists them in `Access-Control-Expose-Headers` —
  and the symptom is not an error, it is a list that appears to have one page.
  `PAGE_EXPOSED_HEADERS` is the list to expose. Nothing in the platform sets CORS today.

  This changes a wire format shipped days ago in #823, whose adopters are `demos/todo` and
  one production vertical. The platform's own control-plane API keeps the body envelope: its
  consumers are the console and dashboard, versioned and deployed with it, so it has no
  unknown client to protect.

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

## 0.80.0

### Minor Changes

- 83b0ca3: Paged reads become a declaration the compiler and the document both understand (#811).

  The keyset pagination convention has existed in `contracts/pagination.ts` since the admin
  log — `?limit&cursor&order` in, `{ entries, nextCursor }` out, keyset never offset — and
  was adopted across the control plane, dashboard and console. Engines and verticals never
  adopted it, so their list reads still return whole tables. This is the seam that lets them.

  An operation declares `paged`, and `output` then carries the **entry** shape:

  ```ts
  'todo/list-items': {
    permission: { key: 'list:contribute', entity: 'list', idFrom: 'listId' },
    input: z.object({ listId: z.string(), limit: …, cursor: … }),
    output: todoEntities.item.fields,   // the ENTRY, not the envelope
    paged: { sortKey: 'id' },
    http: { method: 'GET', path: '/lists/{listId}/items' },
  }
  ```

  - `sortKey` is a **compile-checked join** onto the output's own fields, the same idiom as
    `entityIdFrom` and for the same reason: a cursor over a field the entry does not have is
    a page that silently skips or repeats rows, and nothing downstream would flag it.
  - `HandlerOutput` derives `Page<Entry>` for the handler, so declaring `paged` and
    returning a bare array does not compile. That derivation lives in contracts rather than
    in each vertical's `satisfies` clause — one place to be right about the envelope.
  - The emitted OpenAPI grows `limit` / `cursor` / `order` query parameters and the
    `{ entries, nextCursor }` response schema, built with the same `pageSchema` the handler
    is typed against, so document and code cannot disagree.

  A **total count is opt-in**, because you cannot get one from a keyset page for free and
  business software asks for it constantly:

  ```ts
  paged: { sortKey: 'id', total: true },
  ```

  The handler then returns `countedPageOf` instead of `pageOf`, and the compiler holds it to
  that — swapping one for the other is a type error, not a missing field discovered in the
  UI. The number counts the **filtered** set, the same `WHERE` the page ran under: counting
  the table instead is the mistake that looks right until a second list exists, so there is a
  test for exactly that.

  `todo/list-items` adopts it end to end — declaration, keyset SQL, route, artifact — as the
  worked example the next vertical copies. Its `ORDER BY created_at, id` collapses to
  `ORDER BY id`: a ULID is creation-ordered, so that is the same sequence with one fewer
  column, and a cursor can name it.

  Tested where it can actually break. The scenario suite walks a five-row list two at a time
  and asserts every row exactly once with no trailing empty request, then adds a row
  _between_ two pages and proves the next page does not repeat one — the property an offset
  cannot promise on a table being written to. And because scenario suites invoke operations
  directly and never touch the HTTP layer, `vertical-host` drives `?limit=2&cursor=…` through
  a real Hono app to prove the query string arrives coerced to a number rather than as
  `'2'`.

  Nothing else changes: no other operation declares `paged`, so no other list read moves.
  The remaining adoptions, and the lint that fails an undeclared `z.array()` output, follow.

## 0.79.0

### Minor Changes

- 48ddee6: The error model, phase 1: a closed taxonomy, `problem+json`, and an API surface that
  finally documents how it can fail.

  `packages/contracts/src/errors.ts` lands the contracts half of the error-model RFC
  (`docs/rfc/error-model.md`, issue #113): ten codes, a status and title per code, declared
  per-code extensions, `SubstratError`, and `toProblem` — the one mapper meant to replace
  the seven hand-rolled `onError` handlers that currently choose a status by matching on
  error message TEXT.

  **Nothing throws these yet.** `toProblem` maps an unrecognised throw to `internal`
  exactly as today's transports do, so this ships, is reviewable, and changes no behaviour
  anywhere. The kernel throwing typed errors, and the ScopeDO RPC hop preserving them, are
  phase 2.

  Three decisions worth knowing:

  - **`internal` never carries `detail`.** The posture predates this module and survives it
    verbatim: an unrecognised throw is one nobody reviewed for what it discloses, and these
    surfaces have cross-tenant reach. A test asserts a secret in a thrown message does not
    reach the body.
  - **The body carries a deprecated `error` duplicating `detail`.** Every SPA in the repo
    reads `{ error }`; RFC 9457 permits extension members; so the transports can adopt
    `problem+json` without breaking a single client. It goes away once they are moved.
  - **`isSubstratError` duck-types.** `instanceof` is checked first and not trusted alone,
    because the adapter rebuilds an error crossing the ScopeDO boundary as a plain `Error`
    — which is why `instanceof PermissionDenied` is false in production today.

  `buildOpenApiDocument` now emits failure responses with bodies. The problem schema and
  each failure response live in `components` and are referenced, so a vertical's checked-in
  `openapi.json` gains three lines per failure rather than an inlined body per failure per
  operation — the artifact is a review document, and its signal-to-noise is a constraint.
  The three emitted documents are regenerated in this change.

  `precondition_failed` (412) and `rate_limited` (429) are in the taxonomy so that
  `If-Match` (#129) and rate limiting (#130) add no vocabulary when they land, but they are
  deliberately **not** documented yet: nothing raises them, and documenting a failure that
  cannot occur is worse than documenting none. This narrows the RFC's §6 Q1 leaning, on the
  reasoning that motivated the question.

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

- bb32545: The error model, phase 2: the kernel's errors join the taxonomy — and the RPC hop turns
  out not to carry them.

  `PermissionDenied` and `SecretBoxUnconfiguredError` are now `SubstratError` subclasses,
  so a transport can ask what a throw IS instead of knowing which classes exist. Both keep
  their exact names and messages: `vertical-host`'s classifier and several verticals match
  those strings today, and renaming them would be a behaviour change smuggled into a
  refactor. `errorCodeOf` reads a code by shape — the live property first, then the name,
  then the legacy class names — and `vertical-host`'s `classifyError` consults it before
  falling through to its message patterns.

  **The part worth reading.** Phase 2 was written expecting to make the taxonomy survive
  the ScopeDO boundary. It does not, and the RFC's §3 has been rewritten because the
  measurement contradicts it.

  Workers RPC carries a thrown error's **message and nothing else**. `name` is not a second
  channel: setting it does not deliver a `name` on the far side — workerd folds it into the
  message as `"<name>: <message>"` and resets `name` to `'Error'`. That was implemented,
  and the new test caught it: adopting it would have rewritten every error message on the
  Cloudflare path, turning `permission denied: perm:use` into `PermissionDenied: permission
denied: perm:use` for every log line, vertical `onError` and UI string. It was reverted.

  The measurement is now a test in `adapter-cloudflare`, pinning both halves: that messages
  cross verbatim, and that no class, name or code crosses with them. Every other error test
  in the repo runs in a single isolate, where the class survives and `instanceof` works —
  which is exactly why the production bug (`instanceof PermissionDenied` false on
  Cloudflare) stayed invisible for so long. Nothing crossed the hop in a test until now.

  So the RFC's contingency is promoted to the plan: structure crossing that boundary has to
  travel as a **value** — a discriminated `{ ok, error }` envelope on `ScopeDO.invoke` —
  not as a throw. That is its own change and its own review.

  What holds today: in-process, the real class arrives and the full taxonomy works — the
  SQLite adapter, and any handler in the same isolate as its scope. On Cloudflare a
  transport still classifies by message, exactly as before: no better, and no worse.

## 0.78.0

### Minor Changes

- d3c6d31: Only a **pointable** entity can be pointed at: the compiler now refuses a
  composite-keyed entity where the platform needs one id.

  #804 made a table's identity declarable, so `primaryKey: ['customer_id', 'year',
'month']` is now a legal entity. But an `EntityRef` is one type and one **id** —
  attachments hang off one, grants narrow to one, `ctx.link` joins two, and an
  event is about one and names the single output field carrying its id. None of
  that has a meaning for a table identified by three columns.

  Nothing refused it. Both of these compiled clean:

  ```ts
  manifestEntities(entities, {
    attachmentTargets: [{ entityType: 'budget', readPermission: 'x:read' }],
  });                              // an attachment hanging off no id at all

  emits: { entity: 'budget', entityIdFrom: 'customer_id', … }
                                   // the event is about a THIRD of a row
  ```

  That is the same silence #804 was about, one layer up — and worse, because the
  consequences are a misrouted grant and an ambiguous audit subject rather than a
  schema that merely accepts duplicates. Six positions now refuse it at compile
  time: `parents`, `attachmentTargets.entityType`, both ends of `relations`,
  `emits.entity`, and a narrowed `permission.entity`.

  ```
  Type '"budget"' is not assignable to type '"customer" | "ext"'.
  ```

  **Derived, not declared.** Un-pointable _is_ "the primary key has more than one
  column". A `pointable: true` flag would describe a second time what `primaryKey`
  already says, and two descriptions of one fact are how they come to disagree.

  **A single-column key that is not `id` stays fully pointable** — `primaryKey:
['workorder_id']` is one id, just not spelled `id`, so the side table keyed by an
  engine's id keeps attachments, grants, links and events. Only composite keys are
  excluded, and such a table is still a complete model member: migrations, a row
  type, a place in `model.json`. It is simply not a grant target.

  ## The inference change

  `defineEntities` is now `const`-generic. It has to be: without it a tuple widens
  to an array, the length is lost, and the check cannot be written at all. This
  affects **inference only** — the function still returns its argument unchanged,
  and nothing about runtime behaviour moves. Every field of a declaration becomes
  literal and readonly as a result, not just `primaryKey`, so code that assigned a
  declared `parents` or `key` to a mutable array type may need a `readonly`. All 54
  workspace packages typecheck unchanged; consumers outside this repo are the
  reason this is a minor rather than a patch.

  ## Why the types are written the ugly way

  The mapped type is **inlined at each of the six positions** rather than used
  through the exported `PointableName` alias. TypeScript prints an alias
  unresolved, so an aliased parameter reports the entire entity map instead of the
  names — the #705 lesson, re-verified here. Inlined, the diagnostic lists the
  entities you may actually use.

  Each copy has a `@ts-expect-error` case in `test/model.test.ts`. That is the
  guard against a copy drifting: delete any one narrowing and its directive turns
  unused, which fails `typecheck` — verified by doing exactly that.

## 0.77.0

### Minor Changes

- cbc4538: `EntityDef` can express a primary key that is not `id`, and a table with no
  primary key is now refused rather than emitted.

  `EntityDef` assumed the identity of a row was an `id` field. Where it was not,
  `emitTables` emitted the table **with no primary key at all** — silently. A
  production vertical transcribing 63 entities from a 38-version journal that has
  run against real data hit this on 15 of them, seven of those composite (#804):

  | table                      | journal                        | emitted |
  | -------------------------- | ------------------------------ | ------- |
  | `vertical_workorder_ext`   | `PK(workorder_id)`             | none    |
  | `vertical_time_budget`     | `PK(customer_id, year, month)` | none    |
  | `vertical_number_sequence` | `PK(kind, year)`               | none    |

  It is not a niche shape. The first is the `vertical_` side table keyed by an
  engine's id — the composition pattern the design rules prescribe. Its identity
  _is_ the work order's; an `id` of its own would permit two side rows for one
  work order, which is the thing a primary key exists to prevent. So any vertical
  composing an engine the way the rules describe hits this on its first side
  table. The rest are ordinary value-keyed tables: a counter per `(kind, year)`, a
  budget per `(customer, year, month)`.

  **The silence was the part worth fixing first.** That vertical's own parity check
  compared column names, types and nullability across all 63 tables and reported
  63/63 matching — because it never compared primary keys. The emitted schema would
  have accepted duplicate rows in 15 tables, and nothing said so.

  So the refusal comes before the notation. `primaryKeyOf` resolves an entity's key
  or throws, and both `emitTables` and `emitModel` go through it: an entity with
  neither an `id` field nor a `primaryKey` now names itself in an error instead of
  producing a keyless table, and `lint:model --check` goes red on it too.

  Then the notation:

  ```ts
  ext: {
    table: 'vertical_workorder_ext',
    fields: z.object({ workorder_id: z.string(), route_note: z.string().nullable() }),
    primaryKey: ['workorder_id'],           // → workorder_id TEXT PRIMARY KEY NOT NULL
  },
  budget: {
    table: 'vertical_time_budget',
    fields: z.object({ customer_id: z.string(), year: z.number(), month: z.number(), hours: z.string() }),
    primaryKey: ['customer_id', 'year', 'month'],   // → PRIMARY KEY (customer_id, year, month)
  },
  ```

  `primaryKey` defaults to `['id']`, so nothing already declared changes and no
  checked-in `model.json` moves — an id-keyed entity emits the byte-identical DDL
  it did before. It is kept distinct from `key` because SQL's own distinction is
  the useful one: `primaryKey` is identity, `key` is an additional uniqueness rule,
  and a table legitimately has both. Reading `key` as the primary key when an
  entity has no `id` would have saved a field by conflating two facts. Column order
  is preserved rather than sorted, unlike `key` — a composite primary key is also
  the index its columns are searched by, left to right.

  The columns are checked the way the rest of the emitter checks: a `primaryKey`
  naming a field the entity does not have is a compile error, and a nullable key
  column is refused, because SQLite lets a NULL into a non-INTEGER primary key and
  would not catch it either.

  **And the planner can see it now.** `journalPrimaryKeys` joins `journalColumns`
  and `journalUniques` as the third reader, handling both spellings journals use
  (inline for one column, table-level for several) and replaying renames, rebuilds
  and drops like its siblings. `planMigration` emits the key on a new table and
  refuses a moved one — SQLite cannot change a primary key in place, so that is a
  rebuild and a decision about the duplicate rows already in there, not a diff. It
  distinguishes "the journal built this table without a key" from "the journal
  never built it", because only one of those is a bug.

  The demo parity tests now compare primary keys per table, and fail on the case
  that started this: both sides agreeing that neither has one.

## 0.76.0

## 0.75.0

## 0.74.0

### Minor Changes

- f8bf35e: `http.method` accepts `PUT` (#777).

  The union was `GET | POST | PATCH | DELETE`, with no comment defending the exclusion and no
  semantic argument recorded for it — the demos that shaped it happened not to use `PUT`. A
  vertical with live `PUT` routes therefore could not declare them, and its choice was to break
  25 production URLs by redeclaring them `PATCH`, or to keep the hand-written route table that
  `mountOperations` exists to delete. Neither is a trade an enum omission should force.

  Widened at all four sites — the operation shape, the engine route bindings, the OpenAPI
  catalog, and the host's route derivation — plus the two branches that read the method:
  `PUT` carries a body like `POST`/`PATCH`, and `mountOperations` now dispatches it to
  `app.put`. Purely additive: widening an accepted union breaks no existing declaration, and a
  vertical that does not use `PUT` sees no change.

## 0.73.0

### Minor Changes

- 3b8533d: **zod is now a peer dependency.** Install it alongside these packages:

  ```sh
  npm install zod@^4.4.0
  ```

  Every package here hands out zod schemas that a consumer parses with, composes
  into their own, and that `mountOperations` reads `_zod.def` off to find pinned
  literals. Two copies of zod in one tree means an object made by one is not
  recognised by the other, and the symptom — `expected a Zod schema` — points
  nowhere near the cause. A peer dependency says _use the consumer's copy_.

  The declared range is `^4.4.0` rather than the exact version this repo builds
  against: a peer range should state what the code supports, and pinning it to
  `^4.4.3` would refuse a consumer on 4.4.0 for no reason.

  **A defect this found.** `@substrat-run/contract-tests` shipped **130
  `import("zod")` references in its published `.d.ts` while declaring zod
  nowhere.** It resolved only because contracts had zod as a regular dependency,
  which hoisted a copy into view — not a dependency, a coincidence. It now declares
  it. Two more of the same class turned up when the tree shifted: packages using
  `setTimeout`/`atob`/`btoa` — globals absent from `lib: ES2023` — compiling on an
  ambient `@types/node` nobody had declared.

  That is the general rule now enforced by `pnpm lint:deps`
  (`tools/declared-deps.mjs`) in CI: **every module a package references, in its
  source or its emitted `.d.ts`, must be one it declared.** The `.d.ts` half is the
  sharp one — TypeScript writes the original specifier into declarations however
  the source imported it, so re-exporting `z` through contracts still emits
  `import("zod")` into a dependent's types.

  **Why a lint rather than pnpm's own enforcement**, measured rather than assumed:
  `autoInstallPeers` (pnpm's default) turns a peer conflict into a silent second
  copy — with contracts peer-requiring `^4.4.3` and a consumer declaring `^3.23.0`,
  pnpm reported nothing, and `zod` did not appear once in the peer report even
  under `--strict-peer-dependencies`. And pnpm's peer checking does not reach
  `workspace:` links at all. Full reasoning in `docs/architecture/dependency-policy.md`.

  Internally, shared versions now come from a pnpm `catalog:` so one version is a
  single edit. The `pnpm` settings block moved from `package.json` to
  `pnpm-workspace.yaml`, which is where pnpm 10 reads it — it had been ignored,
  with `overrides` surviving only because they were baked into the lockfile.

  Closes #742.

## 0.72.0

### Minor Changes

- f869541: Engine route binding, and an API document derived from the model.

  **`defineEngineRoutes`** — a vertical declares where a composed engine's
  operations live in its own API. An engine declares no `http` and should not: it
  is entity-agnostic and does not own a URL shape, since a bike shop calls the same
  work order a repair. That left a composing vertical hand-writing most of its
  route table — 17 of Callout's 27 routes. Every `{var}` is checked against the
  engine's input schema, so a path naming a field the engine does not accept is a
  compile error rather than a silent 400.

  The operation NAME cannot be checked at compile time: `ModuleRegistration` types
  its operations as `Record<string, OperationHandler>`, erasing the keys before a
  vertical can see them. `mountOperations` gains `knownOperations`, so a typo fails
  at mount with a message naming it instead of as a 404 the first time somebody
  calls that endpoint.

  **`apiCatalogFrom`** — the OpenAPI catalog, read off the declared operations
  rather than restated. Meridian's hand-written catalog is 226 lines and
  Manyfold's 184, all of it repeating what the model already says. `tag` and
  `description` stay supplied, the same prose/derived split as
  `manifestOperations`.

  **`ApiOperationDoc.http`** — the document now describes the route the server
  actually serves. Before operations declared `http`, the only shape available was
  the platform's `/api/op/{name}` invoke convention, so a vertical serving REST
  routes published a document describing a surface it did not have. Path
  parameters are emitted as OpenAPI `parameters`, and several operations sharing a
  URL merge into one path item. Verticals whose catalogs declare no `http` are
  byte-identical to before.

- 19fb697: The workorder engine declares its operation surface, and a route binding becomes
  a name and a path.

  `defineEngineRoutes` shipped taking the input and output schemas from the
  composing vertical, because the engine only expressed them as TypeScript types.
  That meant a vertical wrote a local `z.object({ orderId })` standing in for a
  shape the engine owns — a description held in agreement by nothing — and the
  operation NAME was an unchecked string, since `ModuleRegistration` erases its
  operation keys.

  The engine now declares all eight operations with `defineOperations`, and
  `defineEngineRoutes` is curried against them:

  ```ts
  export const calloutEngineRoutes = defineEngineRoutes(workorderOperations)({
    "workorder/get": { method: "GET", path: "/workorders/{orderId}" },
  });
  ```

  The result MERGES the engine's declaration with the path, so the engine's real
  schemas reach the router and the API document rather than a restatement. Callout
  loses 40 lines of binding.

  `http` is deliberately absent from the engine: it is entity-agnostic and owns no
  URL shape — a bike shop calls the same work order a repair. `createWorkOrder`
  stays an in-scope function rather than an operation, so a vertical can price,
  label and link in one transaction instead of being offered a second way in that
  skips all of it.

  `timeEntry` and `materialLine` are published as Zod schemas rather than
  interfaces, because an operation declaring what it RETURNS needs something to
  point at.

  **Two type-level checks that were decorative, made real.** The path check read
  `PathAgainst<Op, string>`, and `PathParams<string>` is `never`, which vacuously
  satisfies any input — it accepted every path. It now infers the literal. The
  unknown-operation-name check could not be made to bite at all (the constraint is
  self-referential and inference degrades), so it is **not claimed**: it throws
  when the module loads, naming what the engine does declare.

  **And a cycle the permission checkpoint caught.** With the published schemas in
  `index.ts` and `index.ts` re-exporting `operations.ts`, importing the engine ran
  `operations.ts` before `workOrder` was initialised. They now live in
  `schemas.ts`, which both import — the kind of cycle a warm `dist` hides and a
  tool that actually imports the module finds immediately.

  `@substrat-run/engine-protocol` publishes its four row shapes as Zod —
  `protocolTemplateRow`, `protocolResponseRow`, `protocolSignatureRow`,
  `protocolSignatureRequestRow` — each asserted **exact** against the interface the
  handler returns, in both directions. A declared return that drifts from what is
  actually returned is the defect #695 found eleven times, so the assertion is
  mutation-tested: widening either side stops the build.

  Protocol does not yet declare its operations. Doing so needs its input schemas
  moved to a leaf module first — they sit interleaved with the implementation
  across a 2000-line file, and `operations.ts` importing them from `index.ts` while
  `index.ts` re-exports `operations.ts` is a runtime cycle. See #738.

  Progresses #738; unblocks #739.

- f869541: `narrows` names the permission keys its walk checks.

  An operation that proves access per entity declared only a `reason`, so a key
  reached **solely** by a proof walk contributed nothing to the derived permission
  surface — and would have been absent from the review artifact that exists to make
  a widened permission impossible to miss.

  `narrows` now carries `checks: readonly PermKey[]` alongside `reason`, and
  `permissionsUsedBy` gathers those keys as well as the leading `permission` ones.
  Empty is a legitimate, explicit answer: Callout's portal walk evaluates only
  `workorder:read`, which the workorder engine declares — a vertical restating
  another module's permissions is the same two-descriptions defect this prevents.

  Also adds `manifestOperations(operations, { permissions })`, the operation-side
  counterpart to `manifestEntities`: the manifest's `permissions` list and
  `events.emits` are derived from what the operations declare, with descriptions
  supplied beside the manifest and checked for exhaustiveness. A key an operation
  checks that nobody described is an error rather than an undocumented permission.

  **Migrating:** add `checks` to every `narrows` declaration — the vertical's own
  keys the walk evaluates, or `[]`.

  `@substrat-run/vertical-host` gains `mountOperations(app, operations, resolveStub)`,
  which derives the Hono route table from the operations' own `http` declarations —
  method, path, and which input fields the path carries are already declared and
  compile-checked, so writing them again by hand is a second description that
  drifts. A runtime derivation rather than a generator: the model is TypeScript, so
  `operations` is a live object and there is nothing to emit or regenerate.

  It found real drift on first contact. Callout declared `callout/price-list` at
  `/price-list` while serving — and its web client calling — `/prices`. Three
  descriptions, one wrong, and nothing could contradict it until the route table
  was derived from the declaration. The declaration is corrected here.

  Scope: a vertical's OWN operations. A composed engine's operations carry no
  `http`, because the engine does not own a URL shape — the vertical mounts those
  itself.

- 717600e: A declared `permission` says what it checks against.

  A bare key was ambiguous in the direction that fails **open**. These read
  identically in the model and behave completely differently:

  ```ts
  'todo/create-list': { permission: 'list:create', … }   // checked at the scope
  'todo/rename-list': { permission: 'list:manage', … }   // checked on ONE list
  ```

  Only the handler decided which, via `ctx.check(perm)` versus
  `ctx.check(perm, entityRef)`. A reader of the model could not tell, a reviewer of
  the permission diff could not tell, and an emitter could not generate the check.
  Get the second case wrong and the operation passes for anyone holding the key
  anywhere in the scope — in a sharing app, any member editing any record — with
  every test still green, because only a seed that grants nothing scope-wide would
  have caught it.

  An entity-narrowed check now says so, and says what it narrows to:

  ```ts
  permission: { key: 'list:manage', entity: 'list', idFrom: 'listId' }
  ```

  `entity` is checked against the declared entities and composed engines; `idFrom`
  against the operation's own input, so the check is derivable. Where the id is not
  in the input — an operation taking an item but checking the list it sits on —
  `resolved: '<reason>'` records that this is not a node check while admitting the
  handler must find the entity itself. The two are mutually exclusive and one is
  required, so a check cannot silently say nothing.

  Six `@ts-expect-error` controls prove each join bites: a bad `idFrom`, a bad
  `entity`, both together, and neither. `permissionsUsedBy` reads the key out of
  either form, so the permission review is unchanged.

  Existing bare-key declarations keep their meaning — the node — and now mean it
  explicitly. `demos/todo` adopts the narrowed form on all nine of its
  entity-scoped operations.

  Progresses #736.

- 46b1cac: `renamedFrom` — the one declaration a migration diff cannot derive.

  `planMigration` refused a dropped column, because a diff sees a field gone and a
  field arrived and cannot tell a rename from a drop-plus-add. Guessing wrong drops
  the column and everything in it, so refusing was right — and it also left a
  rename unrepresentable, which is the next thing any app with data hits.

  An entity may now declare `renamedFrom: { current: previous }`, and the planner
  emits `ALTER TABLE … RENAME COLUMN` instead of refusing. Verified against real
  SQLite: the rows survive and a `UNIQUE` constraint follows the column.

  It is the ONLY declaration in the journal that is not derived — including the
  version number — and it is **deletable after use**: once the rename has shipped,
  the old name is gone from the journal and the entry is a gravestone the model may
  remove. Both halves are tested, along with the control proving the same change
  is still refused without it.

  The declaration's KEY is checked by the planner rather than by the compiler:
  TypeScript does not apply excess-property checking when satisfying a generic
  constraint, so an unknown key widens instead of erroring. Written the obvious way
  the constraint reads like a working check and enforces nothing, so it is not
  claimed — `planMigration` refuses it instead, with a message naming the rule.

  **Fixes a live defect in `journalColumns`**, which handled `ADD COLUMN`,
  `DROP TABLE` and `RENAME TO` but not `RENAME COLUMN` — so a renamed column read
  as its old name forever, and a planner deriving from that journal would have
  re-emitted the same rename on every run.

  Closes #734.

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

## 0.71.0

### Minor Changes

- ce44df8: `emitTables` — DDL derived from the entity registry, the first deterministic emitter.

  Every adopter currently hand-writes its `CREATE TABLE` and keeps a test holding it
  to the registry. That test exists _because_ the duplication does; deriving the DDL
  is what deletes both.

  It reproduces the hand-written journals exactly. `emit-parity.test.ts` in Callout
  and Handlebar compares the emitted schema against the checked-in migrations by
  COLUMN SET — not by string, since whitespace, column order and `REFERENCES`
  placement are incidental — and every entity matches.

  - an `id` becomes `TEXT PRIMARY KEY **NOT NULL**`
  - `key` becomes `UNIQUE`
  - `parents` becomes a real `REFERENCES` clause when the entity declares the
    matching `<parent>_id` column, and is skipped when it does not
  - an enum becomes `CHECK (col IN (…))`; a boolean becomes `INTEGER`, since SQLite
    has none

  **It is stricter than the hand-written schemas, and the parity test asserts it.**
  In SQLite a non-INTEGER primary key does NOT imply `NOT NULL`, so `id TEXT PRIMARY
KEY` accepts a NULL id — a hole every `vertical_*` table in this repo has. The
  emitter cannot produce it.

  **It reads the TypeScript, never `model.json`.** `z.toJSONSchema` drops `.refine()`
  and `.brand()`, so an emitter reading the JSON would emit a schema weaker than the
  model declares.

  **It refuses rather than guesses.** A Zod shape it cannot map throws, naming the
  field. #695's 18 broken events came from an emitter defaulting instead — applied
  uniformly, silently, eighteen times.

  Not included: the derived journal (versioning, released-entry freezing,
  expand/contract). This emits a schema, not a migration history — that is the
  bottom-right cell of the plan's lifecycle table and it is unbuilt everywhere.

- ce44df8: Build-time tooling moves out of `contracts` into `@substrat-run/model-emit`.

  `emitTables` and `journalColumns` are things you **run to build**, not vocabulary a
  vertical imports at runtime. Leaving them in `contracts` put an emitter in the
  runtime dependency graph of every vertical that declares a model — tree-shaking
  usually saves you, and "usually" is the wrong guarantee for a package described as
  _the shared vocabulary_.

  **Apache-2.0**, like the rest of the build surface. LICENSING.md's line is whether
  a package is the substrate you run to serve (AGPL — kernel, adapters,
  control-plane-api, engines) or something you build with (Apache — contracts,
  templates, the CLI). A generator is the second, and it never touches a network.

  **`jsonColumn` stays in `contracts`.** It looks like tooling because only the
  emitter reads it, but you _write_ it in your model — it is vocabulary, and the
  boundary is what you author, not who consumes it.

  The two exports belong together: the emitter's claim is "what this emits is what
  the database ends up with", and the reader is how that gets checked. They are held
  to each other rather than each to a hand-written string.

  Thirteen test files across six engines and five demos pick up a devDependency.

## 0.70.0

### Minor Changes

- 9bb7975: `defineOperations` learns the composed engines, so an event can be about an engine's entity.

  `emits.entity` was checked against the vertical's own entities only. But a vertical
  that drives an engine emits about the thing the ENGINE owns — that is the normal
  shape of composition, not an edge case. A production vertical's
  `contract/checklist-toggle` emits `fsk.contract-checklist-toggled` about
  `protocol`, which belongs to engine-protocol, and it could not be declared at all.

  ```ts
  defineOperations(entities, PERMISSIONS, [protocolEntities, workorderEntities])({ … })
  ```

  `emits.entity` now resolves against local ∪ engine names, and a name that is
  neither still fails with both sets listed. The engine's `erasable` declaration
  governs a payload about the engine's entity, which is the only correct reading —
  it is the engine's field, so it is the engine's classification.

  Additive: the third parameter defaults to `[]`, and both existing adopters
  compile unchanged.

  **Why it took a production app to find.** `manifestEntities` got its `engines`
  parameter when Handlebar needed a foreign relation edge; `defineOperations` never
  did, because **neither reference demo emits any event at all** — `emits: []` in
  both manifests, zero `emits:` across both operations files. So `emits.entity` had
  only ever been exercised in test fixtures, where the entity was always local.
  Emitting a fat event on every mutation is a platform rule, which makes the two
  demos the unusual ones.

## 0.69.0

### Minor Changes

- 17a82ec: engine-invoicing declares its entity, and `journalColumns` becomes shared.

  **Why this engine mattered most.** Every demo vertical composes invoicing —
  callout, handlebar, rally, shop — and none could declare an operation returning
  an invoice basis without transcribing this engine's shape into the vertical. That
  is the cost the notation decision (#680) exists to avoid, and it was the first
  wall hit when a vertical was finally built _forward_ from a concept rather than
  retrofitted.

  `invoicingEntities`, `underlagRow` and `underlagLine` are exported;
  `UnderlagRow` and `UnderlagLine` are derived from them rather than written
  beside them.

  Worth recording: this engine exports **no in-scope functions at all**. Its whole
  surface is `consumers` — a vertical composes it by _emitting_, not calling. So
  what a vertical needs from it is not a callable API but exactly this: the entity
  name and the row shape to declare a return against.

  **`journalColumns` moves into contracts.** Three engines had hand-rolled the same
  migration-journal parser and the copies had already drifted — none followed
  `RENAME TO`, so a journal that rebuilds a table under a temporary name (which
  invoicing's 0002 does: create `_new`, copy, drop, rename) would report the
  pre-rebuild columns forever. One implementation now, handling `CHECK (...)`
  continuations, `ADD COLUMN`, `DROP TABLE` and `RENAME TO`.

## 0.68.0

### Minor Changes

- 60789c8: `input` becomes omittable, and the model gains `EntityRow` / `OperationImpl` — all three found by the first adopter.

  **`input` is optional now.** Three of Callout's six declarable operations take no
  body, and a required `z.object({})` cannot say so: a handler accepting only
  `undefined` is not assignable to one accepting `{}`. Omitting `input` means no
  body, and the handler takes `undefined` — mirroring `ApiOperationDoc.input`
  ("Omit = no body") rather than inventing a second vocabulary. `inputOptional`
  remains for the different case of a body that may also be absent.

  **`OperationImpl<Ops, Ctx>`** is the handler map a declared operation set
  requires — CRM-EFF's `satisfies Impl` seam, which is what makes a declaration
  binding rather than decorative. A handler whose input or return disagrees with
  the declaration is an error at the exact method, as is an operation declared and
  not implemented, or implemented and not declared. `Ctx` is a parameter because
  contracts sits below the kernel and must not import it.

  **`EntityRow<T, K>`** is a declared entity's row type — what `ctx.sql.query`
  returns for it. `ctx.sql.query` leaves `T` to the vertical, so every vertical
  hand-writes row interfaces and the schema ends up described three times: the DDL,
  the registry, and `interface CustomerRow`. This collapses the third into the
  second.

- aaf41b8: **BREAKING:** `foreignChildOf` / `foreignChildren` collapse into `relations`, with both sides checked.

  Those two existed for one reason: a relation edge naming an engine's entity could
  not be checked, so the pair at least made _which half_ was unchecked visible. Now
  that engines export their registries, both halves are checkable and the split has
  nothing left to say.

  ```ts
  ...manifestEntities(handlebarEntities, {
    engines: [protocolEntities, workorderEntities],
    relations: [
      { entityType: 'workorder', parentType: 'bike' },
      { entityType: 'protocol', parentType: 'workorder' },
    ],
  })
  ```

  A typo in either position, in either an engine's name or the vertical's, is now a
  compile error that lists the composed set:

  ```
  Type '"protocl"' is not assignable to type '"bike" | "customer" | "protocol" | "workorder"'.
    Did you mean '"protocol"'?
  ```

  Local-to-local edges stay **derived** from the entities' own `parents` and do not
  belong in `relations` — declaring one twice is how two descriptions of a fact come
  to disagree.

  **Fix:** the engines' entity registries were not exported.

  `protocolEntities` / `protocolInstanceRow` (#712) and `workorderEntities` /
  `workorderRow` (#713) were declared and used internally to derive each engine's
  row type, but never re-exported from the package entry point — so the composing
  vertical they exist for could not import them. They are public now, which is what
  made this change possible at all.

- a05cd4d: The operation surface of the model — `defineOperations` (#707).

  #697 declared the entities. This declares what can be _done_ to them, and checks
  the joins that are unchecked strings today. Thirteen compile-time checks, each
  with a failing case in `test/operations.test.ts`:

  **Authority** — `permission` names a _declared_ key (a typo becomes a
  suggestion); an operation carries `permission` **XOR** `narrows`, never both and
  never neither; `narrows` must state a reason.

  **Surface** — `input` is the Zod object the handler already parses, so there is
  no transcription step; every `{var}` in an `http` path names a real input field;
  `gates` name a field of the output and a declared permission.

  **`output` is #695 Ask 2**, and it arrives here rather than as separate work.
  Inference documents accidents — one inferred return carried `contacts?:
undefined`, an artefact of an early return, which generation would have cemented
  into the published API. It is also the prerequisite for the API/UI lane split
  (#682/#683): Wasp gets away without declared returns _because it has no lanes_.

  **Events** — the marquee defects:

  - `entityIdFrom` names a field of the **output**. The #695 defect: 18 operations
    emitted `entityId: String(result.id)` on objects answering with `contractId` /
    `runId` / `instanceId`, because for a mutation writing a child the event is
    about the parent.
  - `piiClass` is mandatory, and `subjectId` is required whenever it is not
    `'none'` — the same invariant `events.ts` enforces with a `superRefine` at
    runtime, moved to compile time.
  - a `payload` field marked `erasable` on **the entity the event is about** is
    refused (§12). Resolving through `emits.entity` makes this exact: a `name`
    erasable on `customer` does not stop an event about an `office` carrying its
    own. A check that refuses correct code trains people to route around it.

  `permissionsUsedBy` and `eventsEmittedBy` derive the manifest's `permissions` and
  `events.emits` from the operations rather than having them written twice.

  **A composer, not a second `defineModel`.** `defineOperations` sits beside
  `defineEntities`, so each half stays independently adoptable — which is what let
  the entity half ship and be taken up by two verticals before this existed.

  Additive: nothing declares operations yet, no manifest changes shape, the whole
  monorepo builds and typechecks unaltered.

- b9dbda9: **BREAKING:** `EntityDef.parent` becomes `parents`, and takes an array.

  `entityRelations` is an **allowlist, not an assertion**. The kernel accumulates
  permitted parents into a _set_ per entity type
  (`adapter-sqlite/src/index.ts:1348-1352`) and `ctx.link` checks membership — so an
  entity legitimately has more than one, and two already do:

  | entity        | parents                 | declared by                 |
  | ------------- | ----------------------- | --------------------------- |
  | `reservation` | `resource`, `member`    | engine-booking, rally       |
  | `protocol`    | `workorder`, `employee` | callout/handlebar, meridian |

  Singular `parent` said _"the parent"_, which is not what the kernel means and
  cannot express those. It had not bitten only because each parent is declared by a
  different module, so no single registry needed both.

  Renamed rather than widened to `Names | readonly Names[]`: a union leaves
  consumers handling two shapes forever, and the plural name is the one that is
  true. Migration is mechanical — `parent: 'customer'` → `parents: ['customer']` —
  and the emitted `model.json` carries an array now, so the artifact of record has
  one shape for anything reading it.

  ***

  **engine-workorder declares its entity and exports its row schema.**

  A composing vertical could not get the entity-type constant its permission-walk
  edges name, nor a Zod schema for the row a declared operation returns — the same
  two gaps engine-protocol just closed. `OrderRow` is now derived from the registry
  rather than written beside it.

  One entity, three tables: `workorder` is what the platform points at; time
  entries and material lines are rows this engine owns and totals.

  It declares **no `parents`**, deliberately. The parent is the vertical's noun —
  Callout takes the manifest's `facility`, Handlebar hangs work orders off a bike —
  and the manifest's hand-written `facility` edge stays until foreign entity names
  become checkable.

## 0.67.0

### Minor Changes

- 5601fa9: `manifestEntities` gains `foreignRelations`, found by the first adopter.

  Callout declares `{ entityType: 'protocol', parentType: 'workorder' }` — **both
  engine entities, neither owned by Callout**. The protocol engine is
  entity-agnostic, so only the vertical knows that protocols hang off work orders,
  and it is the vertical that must declare the permission-walk edge.

  `manifestEntities` assumed every referenced entity was locally declared, which no
  real vertical satisfies. Rather than widen `parent` to accept any string —
  making the checked case indistinguishable from the unchecked one — foreign edges
  get their own field, so they read as a short list of what is _not_ yet verified.
  They become checkable when engines export their entity-type constants (#696 item
  3), at which point the field takes those constants instead of `string`.

  This is what adoption is for: the spike could not have found it, because the
  spike had no engines.

- 81a8c62: An entity registry, so the manifest's entity names have something to be checked against.

  The manifest describes permissions, events, guards, schedules, attachment
  targets, entity relations, searchables and UI contributions. It does not
  describe **entities**. `migrations` is a pointer (`journalDir` +
  `compatibleFrom`), the tables live in raw SQL the manifest never sees, and
  entity _type names_ appear only as bare `z.string().min(1)` fragments across
  four unrelated, individually optional features — `attachmentTargets`,
  `entityRelations`, `searchables` and `ui.entityViews`.

  Nothing checked those four against each other or against the tables. A typo'd
  `parentType` parsed cleanly and produced an edge permission never flows along:
  the tuple evaluator walks a relation that does not exist, and a grant that should
  reach a child silently does not. Now:

  ```
  Type '"custmer"' is not assignable to type '"contract" | "customer"'.
    Did you mean '"customer"'?
  ```

  `defineEntities` declares them; `manifestEntities` composes the
  entity-referencing manifest fragments against that declaration. Checked: every
  `entityType` in `attachmentTargets`, `searchables` and `ui.entityViews`; `key`
  and `erasable` against the entity's own fields; and `searchables.fields` against
  the _named_ entity's fields — the only place a field name appears in the manifest
  today, and nothing checked it.

  `entityRelations` is **derived** from the entities' `parent` declarations rather
  than written a second time. Two descriptions of one fact is how they come to
  disagree, and this disagreement is invisible.

  `emitModel` renders the registry to plain JSON, deterministically (sorted
  entities, sorted `key`/`erasable`, field schemas via `z.toJSONSchema` — the same
  conversion the OpenAPI builder already uses, so no second schema language enters
  the pipeline). **This is the artifact of record**: everything downstream should
  read it rather than the TypeScript, which is what keeps the authoring notation
  swappable — a later change of authoring layer becomes a new emitter writing the
  same JSON, and nothing downstream notices.

  Additive and opt-in: nothing existing declares entities, no manifest changes
  shape, and the whole monorepo builds and typechecks unaltered.

  **Not included, deliberately.** No `lint:model --check` tool yet. No vertical
  declares entities, so a checkpoint would scan nothing — and per
  `tools/permission-diff.mts`'s own rule, _"a checkpoint that checked nothing must
  never print a green light."_ The tool lands with the first adopter.

  `packages/contracts` also gains a `tsconfig.test.json` and a `test` script: its
  `tsconfig.json` includes only `src`, so nothing in `test/` was typechecked, and
  the package had no test wiring at all. `test/model.test.ts` is the feature rather
  than a test of it — a type-level constraint fails _permissively_, so written the
  obvious way every check compiles clean and enforces nothing. Both directions were
  verified: removing a `@ts-expect-error` surfaces the real error, adding a bogus
  one is reported unused.

- 746a885: The mixed edge gets its checkable half checked, and diagnostics name the entities.

  Handlebar's permission walk is `customer → bike → workorder → protocol`, and it
  crosses the ownership boundary in the middle: `workorder` is engine-workorder's,
  `bike` is the vertical's. `foreignRelations` (added by the first adopter) treated
  both sides of every foreign edge as unchecked strings — which threw away a check
  we hold, because the parent of that edge IS a declared entity.

  Split by which half can be checked:

  - `foreignChildOf` — foreign child, **local parent**. `parentType` is strictly a
    declared entity; a typo is a compile error.
  - `foreignChildren` — neither side ours. Unchecked, and visible as such.

  Both collapse back into `parent` when engines export entity-type constants
  (#696 item 3).

  **Diagnostics.** Entity-name positions are now written `keyof T & string` inline
  rather than through the `EntityName<T>` alias. TypeScript prints an alias
  _unresolved_ — the error named the alias and inlined the entire entity map,
  hundreds of characters before anything useful. Inline, it lists the names:

  ```
  Type '"bkie"' is not assignable to type '"bike" | "customer"'.
  ```

  That is one of the costs recorded against the TypeScript decision on #680, and
  this is the cheap half of it fixed.

## 0.66.0

## 0.65.0

### Minor Changes

- daae585: RUNTIME_BASELINE advanced to 2026-06-01 and treated as maintained (#636): a
  staleness test goes red once the baseline falls ~6 months behind, and
  `substrat push` now refuses a `runtimeNeeds` push whose (otherwise ignored)
  wrangler.jsonc pins a compatibility date newer than the baseline — the D-38
  migration can no longer silently downgrade a live worker's compatibility date.
  A hand-authored config that states no date now also gets the baseline instead
  of a second hard-coded default. Verticals on `runtimeNeeds` pick the new
  baseline up on their next push; self-serve-deploy.md documents how an
  already-provisioned tenant adopts a newly declared `blobStores` (one
  idempotent re-provision after promote).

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

## 0.63.0

## 0.62.0

### Minor Changes

- 39807d7: feat: connecting an integration means verified, not stored — and every probe names the provider environment it asked

  **The write path was still claiming more than it knew.** Upserting a credential wrote the row and
  reported success; the console said "Connected", which was a statement about our own database. The
  first evidence the provider disagreed arrived on the next dispatch or sweep — after a signature
  request had already failed.

  The relay now checks the candidate credential with the provider _before_ any write:

  - **Refused** (the provider answers 401/403) → `422`, and nothing is stored. The order is the
    whole point on a rotation: writing first would replace a working credential with a broken one.
    The provider's own message rides the response, so the connect dialog keeps what was typed and
    says what is wrong instead of "couldn't save".
  - **Unreachable** (timeout, 5xx, DNS) → stored, reported unverified. Deliberately _not_ a refusal:
    rejecting during a provider outage would make it look like every tenant's keys had gone bad, and
    would block the rotation someone is attempting because things are broken. `ConnectionProbe.refused`
    is what separates a provider speaking about the credential from a provider that did not answer.
  - **Accepted** → stored, and the successful pre-flight is recorded as health, so a just-verified
    connection reads "last used just now" rather than "connected, not used yet" — the same empty
    claim in different words.

  Both write paths get the gate: the dashboard's connect and a vertical's own admin screen through
  `/internal/connections/upsert`. A provider with no candidate probe registered behaves exactly as
  before — the check is available, never assumed.

  `probeScriveSecret` tests a secret that is not stored yet (no connection opened, no health written
  against the live one), and `ScriveApiError` carries the HTTP status so a 401 is _classified_ rather
  than inferred from a message string.

  **Every probe also names the environment it asked.** A production credential sent to Scrive's
  testbed returns 401 — byte-for-byte what a mistyped key returns — so a verify result that does not
  say which Scrive it called sends an operator to check the wrong thing. It is now the first fact on
  both the success and the failure answer: `production (scrive.com)`, `testbed (api-testbed.scrive.com)`,
  or the bare host.

## 0.61.0

### Minor Changes

- ee491fc: feat: the Integrations detail actually tells you something — which credential is loaded, and the provider's own archive (not just what we sent)

  Three gaps left by #605's first pass, all found by using the screen:

  **"Manage" opened an empty form.** On the account-level Integrations page, a connected provider's
  primary button still went to the connect dialog with four blank fields — which reads as "your
  credentials are gone". It now opens the detail; rotating is one click further in, where replacing
  a credential belongs.

  **Nothing showed which credential was loaded.** The store's write-only rule is right, but with no
  view at all "connected" and "connected with a mistyped token" looked identical, and the only
  repair on offer was to paste all four fields again blind. `GET /tenants/:t/connections/:id/credential`
  now answers a reduced view, produced by the connector — the only party that knows which of its
  fields are identifiers (Scrive's own UI calls two of the four "credentials identifier") and which
  are secrets. Identifiers come back whole; secrets come back as a bullet run plus their last four
  characters, and anything shorter than eight characters is masked entirely rather than mostly
  revealed. Enough to tell two credentials apart by eye, never enough to sign a request. There is
  still no reveal and no edit-in-place: replacing a credential is rotation.

  **Activity only showed our own dispatches.** The ledger is complete for what this platform sent
  and blind to everything else in the provider account — including documents someone created in
  Scrive's own UI, and anything sent before the connection existed. `GET …/activity?source=provider`
  lists the provider's archive instead, marking which rows came from this app (via the
  `substrat_instance` tag the connector already sets). Neither view is a superset of the other, so
  `source` travels in the answer, and the detail view offers both. Unlike the ledger read, the
  provider read refuses rather than degrading on a provider failure: an empty list would read as
  "the account is empty", which is a lie an operator would act on.

  The honesty banner and page subtitle now say what is actually true about what a console can see.

## 0.60.0

### Minor Changes

- 92e9e03: feat: an integration becomes something you can interrogate — verify a credential against the provider, and read what the connection has actually done

  Connecting Scrive was a leap of faith. The stored credential was never checked (a typo surfaced
  days later as a failed signing dispatch), and afterwards the only trace of an outbound call was
  health — one line, last-write-wins — because `openConnection` is deliberately unaudited: a row
  per outbound HTTP call would drown the log that matters. Everything else lived in the platform
  worker's logs, which a tenant cannot see.

  Two provider-agnostic reads close that. `POST /tenants/:t/connections/:id/verify` asks the
  provider to accept the credential right now and answers whose account it is; a refused key is a
  `200 { ok: false, error }` carrying the provider's own words, because "this feature is disabled"
  and "invalid credentials" send an operator to different places. `GET …/activity` serves the
  connector's dispatch ledger — the only durable record that a call ever happened — with `?live=1`
  joining the provider's current state, and a `live` flag so a console never presents the platform's
  record as the provider's truth.

  Both dispatch through host-injected `connectionInspectors`, keyed by provider (the `sweepers`
  idiom), so `control-plane-api` still imports no connector and an unwired provider 501s honestly.
  The activity view is the connector's own **projection**, never a raw ledger row: Scrive's rows
  carry the callback capability token, so redaction is structural rather than remembered.

  The Scrive connector gains `getProfile` and `listDocuments` (both verified against the live
  testbed — `/api/v2/getprofile`, not `/api/v2/user/getprofile`), `probeScriveConnection`, and
  `scriveConnectionActivity`. The dashboard's Integrations surfaces get a Details view: health,
  the live grants the connection holds (the readable blast radius), the activity list, and a
  Test connection action. Verifying is itself a use, so it refreshes health too.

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

## 0.59.0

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

## 0.57.1

## 0.57.0

### Minor Changes

- c9911ea: feat(contracts,cli,dashboard): the deploy workflow learns a package directory — monorepos connect nested verticals

  The generated GitHub workflow assumed the vertical is the repo root: install at
  root, `push .`, version gates on the root package.json. `DeployWorkflowOptions`
  gains `path` — pushes and previews build that directory, both version gates read
  ITS package.json, and the triggers gain an editable `paths:` filter so an
  unrelated merge does not deploy the package. Threaded through all three writers:
  `substrat init --ci github --path <dir>`, the dashboard's setup-ci and
  workflow-preview endpoints (the slug now derives from the directory basename,
  not the repo name), and a directory field in the connect form. Root spellings
  collapse to the pathless file; traversal is refused in the generator. The CLI's
  top-level errors now carry an `error:` prefix so a failure is not read as more
  wrangler chatter.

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

## 0.55.0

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

## 0.52.0

### Minor Changes

- 0e45268: feat(control-plane): render meters 1–2, and say why 3–4 have no number (#38)

  §5 has said "meter, do not bill" since it was written, and then metered nothing. Two of
  §9's four meters were always free — a `COUNT` over the directory and a `GROUP BY` over the
  entitlement store — and neither was surfaced anywhere. `readMeters(actor, { tenantId? })`
  is both, as one stamped reading: fleet-wide, or narrowed to one tenant.

  What made this worth an aggregate rather than arithmetic over `listScopes` is that the
  billable rule is a **commercial** definition, and it now has exactly one home
  (`foldMeterReading` in the kernel; each adapter supplies three projections):

  - **Billable means effective, not stored.** Suspending a tenant leaves every scope row
    `active` while `getScope` fails closed for all of them — so those scopes count as
    suspended. A meter over stored status would invoice a tenant-wide outage. The same rule
    keeps meter 2 in step with meter 1: a SKU held by a suspended tenant is still held, and
    is still not revenue.
  - **Expiry is decided at the reading's instant.** A lapsed grant bills nothing but reports
    as `expired` rather than vanishing — a lapsed trial is a renewal, not an absence.

  Meter 2 groups by `(entitlementKey, plan)`, because the flags _are_ the SKUs and `plan` is
  what makes a tier data instead of operator convention.

  `GET /meters[?tenantId=]` is staff-only (absent from `BUILDER_ROUTES`) and audited like
  every directory read — the K-24 row's `resultCount` is the tenants covered, so "read one
  tenant's meter" and "metered the whole fleet" are distinguishable acts. Nothing is stored:
  a reading is recomputed per call, because a persisted running total is the first half of
  the billing ledger D-30 declined to build.

  Meters 3 and 4 get no field, no route and no placeholder. They are uncomputable **by
  construction** — the outbox is per-scope-database with no cross-tenant fan-in, reads emit
  nothing, and the cross-tenant order flow does not exist — and the console now says that
  where someone would go looking for a usage number, instead of leaving it to be re-proposed.

## 0.51.0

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

- d7d8fa9: feat(control-plane): export a whole tenant — Art. 20 portability, and the escrow handover (#36)

  `GET /tenants/:t/export` returns one tenant, whole, in one file: the tenant record, its
  scopes, orgs and memberships, roles, entitlements, identity links, hostnames, the store
  ledger, connections — and each scope's database.

  **Composed only from the sanctioned reads** (`listScopes`, `listOrgs`, `listMembers`,
  `listRoles`, `listEntitlements`, `listIdentityLinks`, `listHostnames`, the store ledgers,
  `listConnections`, `exportScope`), which is a constraint rather than an implementation
  note: control-plane.md §7 says the control plane must not acquire a back door into scope
  databases, and an export that reached past the audited surface would _be_ that back door.
  Because every part is already K-24 access-logged, so is the whole. No adapter changes —
  both adapters get it because they already implement the seam.

  **A different shape from #40's directory dump, deliberately.** That one is raw tables for
  _recovery_: complete, replayable, unreadable to a customer. This one is one tenant's slice
  in the platform's own documented vocabulary, so the receiving party can read it without
  knowing our schema. Only the per-scope `data` is raw, because that half has to be loadable
  — and the round trip (export → `importScope` → same tables, same row counts) is a test
  rather than a claim, which is #36's own acceptance criterion.

  Four rules, each of them a way of not lying about what the file is:

  - **Masked by default; `?full=true` is the break-glass** — the same posture as `scope
pull`, with one heuristic sweeping _both_ halves. Driving this surfaced a real gap: an
    identity link's `externalId` is usually the person's email, and the shared PII heuristic
    did not match it. `external_id` is now in the column list, which also masks opaque
    third-party ids in a masked pull — the lossy direction of a trade that costs fidelity
    nothing and a leak everything.
  - **Tombstones are exported; their data is not.** An archived or reaped scope's record is
    part of the tenant's history; a reaped scope has no storage left, so nothing in `data`
    claims to be its data.
  - **Stores are inventoried, not contained** — per-tenant D1/R2 stores appear as a ledger.
    Their bytes are not in the file, and an export that omitted them would read as complete.
  - **The admin log is `full`-only** — it records what _staff_ did, so it is not Art. 20
    material, but it is what an escrow or a dispute needs.

  **Jurisdiction refuses as a unit**: one pinned scope taints the file (K-7/K-32), so the
  route refuses rather than exporting the global scopes and quietly omitting the rest.

  New `tenantExport` contract, composed from the existing schemas rather than restating
  them. `maskRecords` joins `maskDump` so object-shaped records get the same sweep as
  table-shaped ones.

  Not in this change: retention. The admin log is append-only with no sweeper and the backup
  buckets have no lifecycle rule — deleting from an audit log §4.4 says is kept whole is a
  policy decision, tracked rather than assumed.

## 0.49.0

### Minor Changes

- a13c8fb: feat(ci): generate the deploy workflow, and name an immutable per-build preview URL (#509)

  The CI recipe is now a generator rather than prose. `deployWorkflowYaml` moves into
  `@substrat-run/contracts`, and the new `substrat init --ci github` writes the same
  `.github/workflows/substrat-deploy.yml` the dashboard's one-click setup commits — for the
  builder who owns their own CI, or who wants the release-train shape (`--release changesets`:
  only a `package.json` version move releases; ordinary merges just move the test env).

  Why generate it: the workflow encodes a version-label discipline that is load-bearing and
  undiscoverable from `--help`, and the hand-written one got it wrong — it pushed
  `--version 0.1.<run number>` on every run, claiming a real registry patch coordinate each time
  and punching holes in the version sequence. Generated runs now use the registry bump for a
  trunk release, the repo's own version for a changesets release, and a semver **prerelease**
  label for everything else, which `nextVersion`'s anchored parse skips.

  The PR sticky comment now names **two** URLs: the sticky `--pr-<n>` preview, which is rebound
  on every push, and — when the repo opts in with the `SUBSTRAT_PER_BUILD_PREVIEW` variable — an
  immutable `--pr-<n>-<run>` URL frozen to exactly that build. A moving pointer is only safe when
  every build is also addressable, so "the bug on the PR preview" can always de-reference to a
  fixed artifact. The comment bodies are rendered from one module for both writers, so the
  CI-written and platform-written comments are byte-identical rather than merely similar.
  `SUBSTRAT_TEST_SCOPE_ID` likewise makes every merge rebind a long-lived test environment,
  keeping "tracks main" a CI step rather than a platform noun.

- f11a961: feat(deploy): native static assets for dispatched verticals (#340)

  A vertical can now declare `runtimeNeeds.assets` — a directory of built files plus how the
  runtime should route paths against it — and the platform uploads those files to Cloudflare's
  own asset store through the three-step `assets-upload-session`. They are served from the edge
  without invoking the worker, and versioned atomically with the code.

  This replaces inlining the whole SPA into the worker bundle as base64, a workaround justified
  by "WfP dispatch has no static-assets path" that has been stale since Workers for Platforms
  grew that endpoint. The cost it removes is concrete: ~+33 % encoding overhead counted against
  the script-size limit (Meridian's and Manyfold's inlined SPAs are ~3.9 MB of generated source
  each), the whole UI re-parsed on every cold start, and a worker invocation for every image.

  Assets are **not a binding** — they are a top-level upload path — so they can neither be
  allowed nor refused by the §4 binding allowlist. D-44 records the separate decision: the bytes
  are admitted because they carry no reach (inert, public, no code and no credential), while
  their **content-address is verified** — the asset store dedups by hash across the whole
  dispatch namespace, so the control plane re-derives every hash from the received bytes and
  refuses a mismatch rather than letting one push decide what another vertical's identical-hash
  asset serves. An `assets.binding` (programmatic `env.ASSETS`) is refused at push time rather
  than dropped silently, since a worker shipped with an undefined `env.ASSETS` looks deployed
  and 500s on first request.

  The file manifest is retained with the rest of the deploy manifest, which is what lets a
  **promote** re-attach a version's assets onto the stable serving script from content addresses
  alone — the archive script gives back the modules (#286), dedup gives back the assets. A
  re-serve that finds the runtime has dropped bytes it cannot supply refuses and says to push
  again, instead of serving a half-broken page.

  The dashboard gains a per-version Assets panel (path, type, size, content hash) over the
  manifest it already persisted.

## 0.48.1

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

## 0.47.0

### Minor Changes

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

- 3fcf34b: Give hosted verticals a sanctioned way to send transactional mail — the resolution of the
  outbound-policy open question (#303). The sandbox deliberately keeps `send_email` off the §4
  allowlist (and a Workers-for-Platforms dispatch script cannot bind it anyway), so a vertical
  never sends directly: it POSTs to the control plane's new `POST /internal/email/send` **relay**,
  which sends on its behalf — but only if that vertical holds the staff-granted `emailSender`
  capability. The `from` address is always the platform's onboarded sender.

  The capability mirrors `tenantProvisioner` exactly, as three parts:

  - a manifest **request** — `package.json` `substrat.sendsEmail`, carried on push into the
    registry as `sendsEmail`, refreshed on every push and granting nothing by itself;
  - a registry **grant** — `emailSender`, a directory flag a push can never set or keep, flipped
    by the new staff op `setVerticalEmailSender` (and the console's "Grant email sender" toggle);
  - a platform-held **relay** — `PlatformRelayEmailTransport` (another `EmailTransport`
    implementation) on the vertical side, and the control-plane endpoint on the other, which
    re-derives _which_ vertical is calling from the named `(tenant, scope)` and checks the grant
    against that. Holding the shared `PLATFORM_SECRET` (injected into every dispatch script, and
    the relay's auth) is not enough. The control plane's own origin is injected into every vertical
    as `CONTROL_PLANE_URL` so it knows where to POST.

  `HostAdmin` gains `setVerticalEmailSender`; both adapters persist a nullable `email_sender`
  directory column (a directory schema change, not a module migration). The auth-server demo
  declares `sendsEmail` and uses the relay transport when hosted, so its Better-Auth
  `sendResetPassword` flow finally delivers on a dispatch install. Everything is additive — every
  existing manifest, registry row, and `HostAdmin` call site keeps compiling.

## 0.46.0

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

## 0.44.0

## 0.43.0

## 0.42.0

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

## 0.40.0

### Minor Changes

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

## 0.37.1

## 0.37.0

## 0.36.1

## 0.36.0

## 0.35.0

### Minor Changes

- 17eec41: Platform intent handlers for the manager-vertical capability (#412): `provision-tenant`
  and `set-entitlements`. A manager vertical (a console whose job is to add tenants — the
  an issuer console is the first consumer) enqueues via `ctx.requestPlatform`; the drain now
  executes both kinds with `HostAdmin` authority. `provision-tenant` creates a NEW customer
  tenant, grants its entitlements, and materializes its first scope running the PAYLOAD's
  vertical exactly as a first install would (serving-deployment resolution, per-tenant store
  mint (#301), `provisionInstance` with the #310 projection, config delivery, activate) —
  all ids are payload-proposed join keys, so an at-least-once drain converges.
  `set-entitlements` reconciles a managed tenant to a plan's target set — grant what's
  named, revoke declared-but-absent — and re-projects into the tenant's auth scope via the
  vertical's idempotent reconcile.

  Because a new tenant has no proving parent scope, admissibility is bounded on the
  MANAGER: a tenant-provisioner capability (the control plane's `TENANT_PROVISIONERS`
  deployment config while every manager is first-party) and the manager's registry-declared
  SKU universe, which bounds both grant and revoke. Contracts gain the wire schemas
  (`provisionTenantPayload`, `setEntitlementsPayload`, `entitlementSelection`, kind
  constants) matching the console's `intents.ts` verbatim.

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

## 0.32.0

### Minor Changes

- 99af6b6: Add `resolveScopedEnvSpec` — read a hosted instance's delivered per-scope config overlaid on its envSpec defaults

  A hosted vertical's per-install settings (saved in the dashboard Env tab, delivered via
  `/internal/configure`) land in the scope's own storage, not in worker bindings. Env-spec
  `default:` values ride as worker bindings shared by every install of one serving script, so
  `resolveEnvSpec(env)` can only ever return the deployment-wide default — a vertical that reads
  it silently ignores a saved per-install override.

  `resolveScopedEnvSpec(spec, raw, delivered)` is the pure merge that fixes that: precedence
  **delivered > env > default**, declared keys only (the manifest stays the allow-list), an empty
  delivered value is not an override, and `missingRequired` is recomputed over the overlaid values.
  It stays dependency-free; each vertical supplies `delivered` from its own per-scope store.
  `resolveEnvSpec` is documented as deployment/defaults-only, and auth-server's `effectiveCfg` now
  uses the shared helper instead of a hand-rolled overlay.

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

## 0.31.0

### Minor Changes

- fbf0704: Multi-scope Manyfold: archive a site.

  Rounds out scope management (create + switch were already there) with **archive**, reusing the
  platform-intent mechanism — archiving a scope is a platform action the sandbox-clean vertical can't
  do itself, so it's another intent kind:

  - **contracts:** `archive-scope` kind + `archiveScopePayload` (`{ scopeId }`).
  - **control-plane-api:** `archiveScopeHandler` — the drained scope proves the tenant; the target
    must be under that same tenant and run the same vertical (verified against the directory), then
    `host.admin.archiveScope`. Idempotent (an already-archived/absent target is a no-op success).
  - **control-plane worker:** registers `archive-scope` alongside `provision-sibling` in the drain.
  - **vertical-auth:** `IdentityDO.forgetSite` drops a site from the per-tenant registry.
  - **Manyfold:** a `manyfold/archive-site` op (`content:manage-sites` — no new permission) enqueues
    the intent; `POST /api/sites/:slug/archive` runs it as the caller, then optimistically drops the
    site from the registry so the switcher updates immediately.
  - **Manyfold app:** an admin-only **Archive** control next to the switcher (shown only when the
    tenant has more than one site); it archives the current site and switches away.

  Tested: the handler archives its target + is idempotent + refuses a cross-vertical target;
  `forgetSite` drops a site; the `archive-site` op enqueues an `archive-scope` intent and an author is
  denied. Refs #358.

- 41d01f6: Platform intents, Phase B2: the drain engine + `provision-sibling` handler.

  The platform-side execution for `docs/architecture/platform-intents.md`. Because a scope's intent rows
  live in the vertical's own deployment (K-31), the platform PULLS them over the vertical's
  `/internal` surface: `VerticalClient` gains `listPlatformRequests` / `settlePlatformRequest`
  (the B1 read/settle surface, now reachable cross-deployment).

  - `drainScopePlatformRequests(client, ctx, handlers)` lists a scope's pending intents, dispatches
    each to the handler registered for its `kind`, and settles the outcome — an unknown kind settles
    `failed` (never a silent drop), a thrown handler settles `pending` (retried next drain).
  - `provisionSiblingScope(...)` extracts the exact sequence M1's `POST /tenants/:tenantId/scopes`
    route runs (inherit parent vertical/jurisdiction → provision → materialize → activate) into one
    reusable home; the route now calls it. `provisionSiblingHandler` wraps it as the
    `provision-sibling` intent handler, with two-phase idempotency (a scope id minted on an earlier
    pass is reused, so a retry targets the same sibling).
  - `contracts` gains the shared `provisionSiblingPayload` (`{ slug, name, owner }`) + the
    `provision-sibling` kind constant.

  Tested with a fake vertical transport (dispatch → settle: done / unknown-kind-failed /
  thrown-pending) and against a real SQLite host (the handler provisions + activates a sibling under
  the parent tenant, seating the owner). The triggers — the periodic sweep phase and the router kick,
  plus each vertical's `/internal/platform-requests` endpoints — are Phase C. Refs #358.

## 0.30.0

### Minor Changes

- a698959: Derive the permission registry from a typed source, and require it in the deploy manifest (D-41).

  D-39 shipped the declared permission surface in the deploy manifest but left three seams as
  convention and introduced a machine-only generated file in git. The surface was discovered by a
  by-name `MODULES`/`ROLES`/`ENTITY_GRANTS` re-export from each vertical's `seed.ts` (wrong name,
  wrong file, or a vertical outside `demos/`/`apps/` vanished from the checkpoint with no error);
  `push` read a checked-in `permissions.json` and treated its absence as a silent empty surface; and
  `deployManifest.registry` was optional, so a push could carry no declared surface at all.

  Now the surface is declared once via a typed `definePermissions({ modules, roles, entityGrants })`
  in `@substrat-run/contracts` — a compile-checked single source. The checkpoint tool discovers it
  from a declared `package.json` `substrat.permissions` pointer rather than a `seed.ts` re-export
  (a package with a `seed.ts` but no pointer is now a hard error, not a silent skip), and emits only
  the human-readable `PERMISSIONS.md`. The machine-readable `permissions.json` is gone from git:
  `substrat push` derives the registry from the typed entry with the same new
  `buildPermissionRegistry`, bundling the entry with esbuild (deps left external, so a node-ful entry
  still resolves its own `node_modules`) and hashing the result into `digests.permission` — proven to
  reproduce the previously-committed files byte-for-byte, so the digest is unchanged.

  `deployManifest.registry` is now **required**: a push that declares no surface is rejected at the
  trust boundary and by the CLI before upload (absence is never a silent empty registry; a vertical
  that genuinely exposes nothing ships an explicit empty registry). A lenient `storedDeployManifest`
  (registry optional) is used only for re-reading manifests persisted before this change, so old
  versions stay readable and re-deployable in place. `@substrat-run/cli` gains an `esbuild`
  dependency.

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

## 0.29.0

## 0.28.0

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

- 5a3ef82: Ship the vertical's declared permission surface in the deploy manifest (D-39).

  The permission registry — every key + description a registered manifest declares, the
  role templates provisioning defines, and the entity-grant shapes — existed only at build
  time as `demos/*/PERMISSIONS.md`. The deploy manifest carried `ownerGrants` and a
  `digests.permission` HASH of that surface, so the platform committed (at promotion) to
  content it did not hold, and the dashboard kept a hardcoded third copy. Worse, the digest
  was a placeholder: it hashed the worker's `bindings`, not any permission content, so the
  "permissions changed" promotion checkpoint fired on binding changes and missed real
  permission changes.

  Now `deployManifest` carries a first-class `registry` (`permissionRegistry`:
  `permissions[]` with `declaredBy`, `roles[]`, `entityGrants[]`), and `digests.permission`
  is its content hash. `tools/permission-diff.mts` emits a machine-readable
  `permissions.json` next to `PERMISSIONS.md` — from the SAME `MODULES` + `ROLES` +
  `ENTITY_GRANTS` the host registers — CI-checked with `--check`, so it cannot drift from
  what is enforced and it never requires the CLI to load (or execute) module code. `push`
  reads that checked-in artifact and injects it; the digest is a canonical, formatting-
  independent hash of the surface, so it moves iff a key, description, role, or grant shape
  moves. Additive and optional (D-28): a vertical shipping no registry hashes the empty
  surface (never bindings again), and the control-plane trust-boundary parse accepts the
  new field unchanged.

  This is what a tenant-facing permissions view (and a real version-to-version admission
  diff) consume without new backend plumbing.

- 4c275df: The hosted-vertical sandbox is a positive binding allowlist, not a denylist (#302).
  `assertSandboxContract` used to refuse a known-bad shortlist — `CONTROL_PLANE`, `service`
  bindings, cross-script DO — and allow **everything else by omission**: KV, Queues, R2, and
  analytics were never named or validated, and an unrecognized binding type sailed straight
  through. "What passes" was an emergent property of what the denylist forgot to ban, so a
  builder couldn't predict admission and the platform couldn't say what it permitted.

  Inverted: a vertical may now declare only its OWN resources, from one written set —
  `ADMISSIBLE_BINDING_TYPES` in `@substrat-run/contracts`, so the CLI can predict admission
  from the same list the control plane enforces. Permitted are its `durable_object_namespace`
  (own class only — no `script_name`, `class_name` ∈ declared `doClasses`) and own data stores:
  `d1`, `kv_namespace`, `queue`, `r2_bucket`, `analytics_engine`, plus inert `secret_text` /
  `plain_text` config. Anything else is refused **by omission**, with a message that names the
  offending binding and its type and points at self-serve-deploy.md §4.1.

  Two posture calls, now documented rather than incidental: own→own **`service` bindings stay
  rejected** (a hosted vertical is one serving script — no own sibling to bind, and platform
  reach is the router, K-27); own **`d1` stays admitted**, but its `database_id` ownership is
  still unproven and trusted under model-B human admission until platform provisioning injects
  the id (#301). `CONTROL_PLANE` is refused by **name** whatever type it claims, so a
  masquerading binding can't slip through the type check.

  `type` stays a free string at the schema layer on purpose: a refused type produces a named,
  actionable rejection instead of a generic Zod parse error. Decision D-40; §4.1 enumerates the
  full permitted/rejected/why table.

- d4bf108: Surface hostname binding is operator-facing (K-26 multi-surface exposure — the Egeryds
  EKA ask). The vertical side always worked: one scope, one worker, one bundle, and
  `readRoutedNode(...).surface` decides which app the hostname serves. What was missing
  was any way to GIVE a second surface a URL; `bindHostname` existed but nothing
  operator-facing called it.

  The dashboard's Domains tab is now real: it lists an app's bindings (hostname, surface,
  status, canonical), mints a platform hostname for a surface (`crm.global…` + `eka` →
  `crm-eka.global…`, live immediately — it rides the wildcard cert), records a custom
  domain as `pending` into the §4.2 lifecycle, and unbinds with the canonical-demotion
  rule stated in the UI. The default hostname is refused for removal — deleting the app
  retires it. Both mutations gate on `dashboard:provision-app` in the caller's own scope
  and land on the activity trail as `hostname-bound` / `hostname-unbound` (migration 0009
  widens the event CHECK, rebuild-and-copy like 0005–0008). A custom-domain form never
  accepts platform names — that path is the mint, so labels can't be squatted cross-tenant.

  The control plane's hostname routes join `BUILDER_ROUTES`, tenant-narrowed: a builder
  lists only its own tenant's rows (a foreign `tenantId` in the query loses silently),
  binds only into its own tenant, never supplies `region` (an EU-residency claim, K-30),
  and a foreign hostname on status/unbind reads 404 — indistinguishable from absent. CLI
  parity rides that: `substrat hostnames <slug>` lists an install's bindings,
  `… bind <slug> --surface eka [--domain …] [--scope …]` mints or records, `… unbind
<hostname>` removes.

  Verticals may declare their surfaces — package.json `substrat.surfaces: [{ name,
label }]` rides the deploy manifest to the registry like `envSpec` (metadata, not
  behavior, not in any digest; the anchor #111's per-surface operation-sets extend
  later). The declaration buys the Domains tab a picker instead of free text, and a
  push-time warning naming any hostname still bound to a surface the new version stopped
  declaring — the same spirit as the permission-surface gate, advisory tier. Free-text
  surfaces stay valid everywhere; declaring nothing opts out of the check.

## 0.23.0

### Minor Changes

- 6a86837: Builders keep the substrate vocabulary (#190 part B, D-38): a vertical declares what it
  needs from the runtime in Substrat terms — `substrat.runtimeNeeds` in package.json
  (`entry`, `needsNodeCompat`, an optional pre-bundle `build` command, and its own
  `stores`: binding → durable state class) — and never authors `wrangler.jsonc`. At push
  time the CLI derives the wrangler config (`wranglerConfigFor`), feeds it to the bundler
  via `--config` (written next to the vertical, removed after the build), and assembles
  the deploy manifest from the same derived object, so declaration and bundle cannot
  drift. The compatibility date is the platform's `RUNTIME_BASELINE` (new in contracts) —
  a builder states needs, never substrate config.

  The vocabulary is complete at four fields _because_ the §4 sandbox contract is strict:
  it refuses everything except a vertical's own stores, so own-stores + node-compat + a
  build command is the whole of what a builder may legitimately say. Datastores beyond
  own stores are deliberately absent — those are platform-provisioned, never
  bundle-declared. A hand-authored `wrangler.jsonc` remains the expert/legacy path and is
  ignored (with a note) when `runtimeNeeds` is present.

  Honest limit, unchanged from the issue: this neutralizes the _declaration_, not the
  _toolchain_ — wrangler still bundles in the builder's CI.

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

## 0.21.0

## 0.20.0

### Minor Changes

- d18d788: `buildOpenApiDocument` + `ApiCatalog`: a vertical exports an operation catalog (operation name → summary + the same Zod schemas its handlers parse) and gets an OpenAPI 3.1 document — served live at `/openapi.json` and checked in via `pnpm lint:api` (design/api-surface.md). Uses Zod 4's native draft-2020-12 emit; no new dependencies.
- a39a024: Backup restore / backout (§8's write half): `ScopeHost.restoreScope` loads a
  `ScopeDump` into an EXISTING scope in place (drop-then-replay, migration frontier
  included) — audited as `restoreScope`, refusing unknown scopes. Threaded end to end:
  `restoreScopeLocal` on the Cloudflare host, `/internal/restore` on the vertical
  surface (VerticalClient + the Manyfold reference worker), a staff-only
  `POST /tenants/:tenantId/scopes/:scopeId/restore` control-plane route that delegates
  to the bound version's deployment, and `substrat scope restore <scopeId> --file
<backup>` — accepting a `scope pull` .sqlite, a local adapter-sqlite scope file, or
  a .dump.json.

## 0.19.0

### Patch Changes

- b4a6bee: Routing schemas accept prefixed vertical registry ids: `hostnameBinding.verticalSlug`
  and `routeTarget.verticalSlug` now use the `verticalSlug` schema
  (`<tenantSlug>/<name>` or bare) instead of the bare `slug` pattern. Before this, an
  installed builder vertical's hostname row failed the Zod boundary on read-back, so
  the bind was silently discarded and the app ended up with no URL.

## 0.18.0

### Minor Changes

- d18a247: `HostAdmin.setTenantName` + `PATCH /tenants/:tenantId` — a display-only rename (the
  slug, which registry ids key on, never moves). The dashboard's identity mirror uses
  it to keep the shared directory's tenant names in step with team names, so the CLI's
  workspace picker shows the organization, not a placeholder; the CLI now lists
  workspaces name-first.

## 0.17.0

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

- 81e9408: The deploy manifest becomes a shared contract (#190 part A): `deployManifest` and
  `DeclaredBinding` move from `control-plane-api` into `@substrat-run/contracts`, and
  BOTH ends of the push seam now speak the same schema — the CLI parses the manifest it
  builds with `deployManifest.parse(...)` before uploading, the control plane re-parses
  it at the trust boundary and runs the §4 sandbox contract against the result.

  Before this, `push.ts` hand-rolled a parallel manifest object against a local
  `DeclaredBinding` interface while the server parsed the real Zod schema — a drift
  hazard on the deploy trust boundary, where a shape mismatch surfaced only as a 4xx
  from the deploy endpoint. Now drift is a compile error (shared types) or a local parse
  failure before any bytes are uploaded; a CLI-side effect is that registry metadata
  (`envSpec`, `ownerGrants`, `provides`, `requires`) is validated at push time too.

  `control-plane-api` re-exports the schema and types unchanged, so hosts keep importing
  from the transport package. The CLI gains its first runtime dependency
  (`@substrat-run/contracts`) — deliberate: the alternative was the drift. Part B of
  #190 (a substrate-neutral `runtimeNeeds` manifest section) stays open, gated on the
  product decision the issue describes.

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

## 0.14.1

### Patch Changes

- cb6131c: docs: point every published package's `homepage` at its substrat.net page and
  swap the stale `substrat.ahlstrand.es` doc links in READMEs for `substrat.net`.
  Add the three missing READMEs (`engine-booking`, `cli`, `control-plane-api`).
  Metadata/docs only — no code or API change; a republish is needed for the
  updated README + homepage to render on npm.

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

- 1022c15: **Registry-driven marketplace, phase 3b** (marketplace-publish.md §5) — request-to-publish in
  place, so a builder can drive the whole loop.

  - `HostAdmin.requestPublish(actor, slug)` — an owner records a pending publish request; sets the
    registry `publish_requested_at` on the vertical (both adapters), audited (`requestPublish` admin
    action). `setVerticalListed` now **clears** the request when staff reviews and lists it, so the
    pending queue drains itself.
  - Control-plane endpoint `POST /verticals/:slug/publish-request` — **owner-checked** and on the
    builder allowlist, so an owner asks with a bare slug; staff listing stays the gate.
  - CLI `substrat publish <slug>` now _requests_ listing ("✓ publish requested … an operator will
    review it") instead of flipping it; `substrat unpublish` is the staff unlist.

  The full loop — builder requests → `publishRequestedAt` set → staff lists → `listed` true + request
  cleared — is covered end-to-end (contract-suite across both adapters + a control-plane API test).
  The dashboard "Request to publish" button + a console pending-requests list are the remaining UX.

- 1022c15: **Registry-driven marketplace, phase 1** (marketplace-publish.md) — carry a vertical's
  install metadata to the registry on push, so a later phase can drop the dashboard's hardcoded
  `CATALOG` map.

  - `moduleManifest` gains additive fields: `ownerGrants: permissionKey[]` (the day-one owner
    grant — the role _table_ stays vertical-owned + runtime-customizable), `entitlements`, and
    `provides` / `requires` **capability** lists (`oidc-issuer` etc., wired tenant-side through
    the connection store — no `kind` flag, no bundling). New `capability` contract type.
  - The registry `vertical` + `registerVerticalInput` carry all four; stored as one
    `install_spec` JSON column in both adapters (sqlite + cloudflare), via the existing
    `ensureColumn`/`addColumn` helper, alongside `env_spec`.
  - `substrat push` reads them from `package.json` `substrat.*` and the control-plane deploy
    endpoint validates + stores them on `registerVertical` — exactly the rail `envSpec` rides.

  No behaviour change yet: the dashboard still gates on `CATALOG`. Phase 2 makes
  `availableCatalog`/`createApp` registry-driven.

- 1022c15: **Registry-driven marketplace, phase 2** (marketplace-publish.md §3) — the dashboard's hardcoded
  `CATALOG` map is no longer a gate, so a pushed → promoted → published vertical shows and installs
  with **no dashboard change**.

  - Registry `vertical` gains a `listed` flag (published to the public marketplace) — its own
    column adapter-side (sqlite + cloudflare), set on insert and **never clobbered by a re-push**
    (publish is a distinct action from push).
  - `availableCatalog` is registry-driven: a vertical shows if it's `listed` **or** owned by the
    caller's tenant (private to your team). Takes the caller's `tenantId`.
  - `createApp`/retry read `entitlements`/`ownerGrants` from the registry row (via `installSpecFor`),
    falling back to `CATALOG` for a first-party not yet re-seeded.
  - `ensureCatalog` seeds first-party verticals with their specifics and `listed: connected !== false`,
    so the `CATALOG` map is now just a first-party **seed**, not a visibility/install gate.

  Removes the recurring "add a catalog entry + redeploy the dashboard" step. Phase 3 (the
  staff-reviewed publish action) flips `listed` for builder verticals.

- 1022c15: **Registry-driven marketplace, phase 3** (marketplace-publish.md §5) — the publish action.

  - `HostAdmin.setVerticalListed(actor, slug, listed)` — a staff admission that flips the registry
    `listed` flag (both adapters); idempotent, audited (`setVerticalListed` admin action). Once
    `listed`, `availableCatalog` offers the vertical to every tenant.
  - Control-plane endpoint `POST /verticals/:slug/listing` — **staff-only** (not on the builder
    allowlist), so a builder is refused (the review gate), staff flips it. Mirrors admission (model B).
  - CLI `substrat publish <slug>` / `substrat unpublish <slug>`.

  The `listed` column is set on insert and by this action only — **never clobbered by a re-push**
  (covered by a contract-suite test across both adapters). Any owner may _request_ publishing;
  staff review is the gate (§5). The builder self-serve request surface (a dashboard "Request to
  publish" button) is the remaining UX — the same open question as builder-plane's prod-promotion
  request.

## 0.13.0

### Minor Changes

- 74c9d7b: Add `unassignRole` and `unlinkIdentity` to the `HostAdmin` surface — the inverses of `assignRole` and `linkIdentity`, so authority granted through the kernel can also be taken back.

  - `unassignRole(actor, assignment)` revokes a role assignment by tombstoning the role tuple (K-21): the checker stops resolving it, the tuple stays as audit evidence, and a later `assignRole` of the same `(principal, role, node)` reactivates it. Idempotent.
  - `unlinkIdentity(actor, tenantId, principal)` severs a principal's login from a tenant — keyed by principal (so the caller needs no external subject) and a DELETE rather than a tombstone, so `listIdentityTenants`/`resolveIdentity` stop returning it and a re-invite can re-link a fresh principal.

  Both are implemented in the SQLite and Cloudflare adapters (with a generic tenant/scope tuple revoke on the Cloudflare DOs) and add matching `adminAction` log entries. Together they unblock self-serve member removal: cut a member's access and drop the team from their surface.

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

- 1dff2bd: **Builder writes — self-serve deploy, end to end (builder-plane.md Phase 3).** A tenant user
  can now `substrat login`, `push`, and `promote` their own verticals without staff, and the
  control plane forms the `<tenantSlug>/<name>` id they never type. This makes the Phase-2
  authz mechanism live.

  - **Prefixed vertical ids (`verticalSlug`)** — a new contracts brand allows an optional single
    `<tenantSlug>/` prefix; the registry schemas use it. A builder pushes a **bare** `--slug`;
    the control plane prepends their authenticated tenant's slug, so two tenants can each own a
    `helpdesk` with **no global claim race** (Vercel-style non-scarce namespace). Platform
    verticals stay bare. `deploymentRefFor` already flattens the `/`; hostnames never carry it.
  - **The live builder reader** (`oidcBuilderReader`, control-plane worker) — the same signed
    session the CLI/console carries resolves via the shared identity directory to the tenants a
    user belongs to, narrowed to the selected one → a `(actor, tenantId, tenantSlug)` builder
    principal. **No vetting roster**: self-serve is the point; a user with no workspace is
    declined (sign up in the dashboard first). The audited actor is a stable
    `PlatformActorId` derived from the OIDC subject.
  - **`effectiveSlug`** threads the prefix through every builder vertical route
    (`control-plane-api`), so ownership, filtering and dispatch all key on the real id.
  - **`GET /api/auth/whoami`** — the session's user + the tenants it can build for. The CLI
    calls it on `login` to store a default workspace (prompting when there are several).
  - **CLI** — `substrat whoami`; `substrat promote <slug> --channel dev|staging --version <id>`
    (a builder self-serves non-prod; prod + admission stay staff, model B); `--tenant` /
    `SUBSTRAT_TENANT` / a stored default, sent as `x-substrat-tenant` with a browser session.

  Scope: no auto-bootstrap of a workspace from the CLI (a builder signs up once in the
  dashboard, then the CLI just works) — flagged as a follow-up.

  Verified: control-plane-api (71) incl. the reworked builder matrix under prefixing (each
  tenant gets its own namespace, no collision), control-plane worker (17) incl. a live
  end-to-end builder path (bare push → `acme-co/helpdesk`, whoami, fail-closed no-workspace),
  adapter suites (147 + 153) and `pnpm -r typecheck` all pass.

- 66e752b: **The router dispatches on the scope's bound version (orchestration.md Phase 3, §5.4).**

  `routeTarget` gains `deploymentRef` (nullable): the dispatch script the scope's bound
  version deploys as. The directory read (`resolveHostname` / `readHostname`) now LEFT-joins
  `scope → vertical_version` to resolve it in the same one DO call, so the hot path stays a
  single read.

  The router's `verticalFor` becomes `env.DISPATCH.get(deploymentRef)` when the namespace is
  bound and the scope has a version — the one-line swap K-28 anticipated — falling back to the
  static `VERTICAL_<SLUG>` service binding for a route with no version. A pushed vertical is
  now reachable through the router without redeploying it. The bounded `Worker not found.`
  retry (K-29), armed since K-28, is now live: it fires on the dispatch path.

  Adapters (`adapter-sqlite`, `adapter-cloudflare`) version with contracts (fixed group).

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

## 0.11.0

### Minor Changes

- 858912e: **`jurisdiction` is now `eu | us | global` (non-nullable), defaults to `global`, and `eu`/`us` are gated at the provisioning boundary (K-32).**

  Jurisdiction is fixed at provisioning and a scope's DO can never relocate (K-7), so
  the storable vocabulary has to be final before the first production scope exists —
  widening what can be _stored_ later is a data migration, widening what is _accepted_
  is a one-line change. Two findings forced the shape:

  - **It was recorded but never enforced.** The only DO id minting is
    `idFromName(scopeId)`; `newUniqueId`/`ns.jurisdiction(...)` appears nowhere but a
    deferral comment. So `eu` on a scope today moves no storage and terminates no TLS.
  - **`z.enum(['eu']).nullable()` made `null` mean both "unconstrained" and "nobody
    decided"**, and the provisioning input defaulted to it — so absence silently
    became a residency posture.

  So: `jurisdiction = z.enum(['eu','us','global'])`, non-nullable, defaulting to
  `global` (the honest name for what every scope already is — no subnamespace, placed
  near first access). Legacy `null` rows coerce to `global` on read in both adapters.
  A separate `provisionableJurisdiction = z.enum(['global'])` gates the control-plane
  HTTP boundary: `eu`/`us` are storable but refused with 400 until their enforcement
  (DO jurisdiction subnamespace, Regional Services) is built — `us` is not even a
  Cloudflare DO jurisdiction, so it is a different mechanism behind the same word.
  Gated exactly as `STANDALONE`/`ALLOW_DEV_HEADER` are (K-31).

  No SQL migration: the columns were already nullable `TEXT`. The console's create
  dialog gains a jurisdiction picker with `eu`/`us` shown-but-disabled, so the roadmap
  is visible where the choice is made. Deriving `hostnameRegion` from the scope
  (rather than accepting it separately) is the natural follow-up and is deferred — it
  is not immutability-sensitive.

  The `@substrat-run/*` published packages version together (changesets `fixed`
  group), so kernel, adapter-sqlite, adapter-cloudflare, contract-tests, and
  control-plane-api move with contracts.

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

## 0.9.0

## 0.8.0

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

### Patch Changes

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

## 0.6.0

## 0.5.0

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

## 0.2.1

### Patch Changes

- d929987: Control plane §4.3: entitlement store — `manifest.entitlementKey` finally gates loading

  `manifest.entitlementKey` was declared on every module and read by nothing (D-20
  was a promise with no mechanism). Now a per-tenant `_substrat_entitlements` set
  gates module loading, default-deny: an operation whose owning module's SKU flag
  the tenant does not hold does not resolve — the same fail-closed shape as manifest
  `withdraws`. New `HostAdmin.grantEntitlement`/`revokeEntitlement` (idempotent,
  audited) and `listEntitlements`. The check runs per invoke (the simple, uncached
  path — a DO-cached variant is kernel-design open question 5). Entitlement flags
  are the SKUs meter 2 (§5) counts. Demo seeds grant the flags for the modules each
  vertical runs — the SKU model in use.

- f717014: Control plane §4.4: `PlatformActor` seam + append-only admin audit log (D-30, K-20)

  Every `HostAdmin` mutation (defineRole / assignRole / grant / grantToOrg / addMember)
  now takes a `PlatformActorId` — a staff subject branded distinctly from a tenant
  `PrincipalId` — and writes an append-only row to a new `_substrat_admin_log` in the
  directory, stamped host-side (actor, action, target, before/after, timestamp). A new
  `HostAdmin.auditLog(filter?)` reads it back — the read path for the console history and
  the permission-diff human checkpoint. `defineRole` captures the prior role in `before`.

  Pre-release breaking surface change kept at patch: `HostAdmin` method signatures gained
  a leading `actor` argument. Locally the actor is a dev stub; real staff auth gates
  exposing the surface, not building it.

- 6393a8e: Control plane §4.2: scope lifecycle + structural audit + mandatory tenant

  `provisionScope` becomes the first audited scope-lifecycle transition — it now
  takes a `PlatformActor`, requires an existing active tenant (a scope with no
  tenant record fails closed), and audits. New `HostAdmin.suspendScope`,
  `unsuspendScope`, `archiveScope`, and `unarchiveScope` implement the §3.3
  transitions, validate the legal transition graph (fail closed on an illegal
  one), and audit before/after; un-archive is an explicit restore, never a silent
  flag flip. `getScope` now gates on both tenant-active AND scope-active, so
  suspend/archive actually contain.

  Audit is now a single `recordAdmin` choke point every mutation routes through —
  "no mutation without a durable record" holds by construction, not per-method
  discipline. The step-2 "legacy scopes without a tenant" passthrough is removed:
  every scope has a tenant with a status.

- 2dd4175: Control plane §4.1: tenant registry + lifecycle status

  A real `tenants` table in the directory replaces "a tenant is a ULID nobody used
  before". New `HostAdmin.createTenant` (idempotent, audited), `setTenantStatus`,
  `listTenants`, and `getTenant`. A tenant whose status is not `active` fails
  `getScope` closed for every scope under it — the K-3 fail-closed path, the
  containment lever for non-payment or an incident, reversible without deletion.
  Scopes provisioned without a tenant record (legacy path) are not gated, keeping
  the change backward-compatible.

## 0.2.0

### Minor Changes

- 604883b: Manifest-declared operation guards and operation withdrawal — compliance gates a reviewer can enumerate.

  A vertical declares an unconditional gate in its manifest (`guards: [{ before, predicate, config }]`); a module contributes the named predicate (`predicates` on `ModuleRegistration`, typed `GuardPredicate`); the kernel evaluates it inside the guarded operation's own transaction, before the handler, failing closed. `withdraws` lets a vertical suppress an engine's default operation binding so the guarded wrapper is the only door — without it a gate is reviewable but bypassable. Both are optional and additive: existing manifests parse and behave unchanged.

  The protocol engine gains a `protocol/all-signed` predicate and the `requireCountersigned` in-scope function; the work-order engine exports `closeWorkOrder` as an in-scope function (its `workorder/close` operation is now the thin binding). The scope-host contract suite covers guards and withdrawal, so every adapter must implement both.

## 0.1.0

### Minor Changes

- 7583dab: First end-to-end feature set: the kernel deltas that carry a running vertical.

  - **Contracts**: relationship tuples with proof-path `Decision`s (an unexplained allow is
    unrepresentable), entity-narrowed capability grants, `entityRelations` and `ui`
    contributions on the module manifest, shared `money` schema with exact decimal
    arithmetic, attachment `visibility` classification.
  - **Kernel**: `registerModule` (manifest + migrations + operations + consumers),
    `OperationContext.link`, entity-aware `PermissionChecker`, `HostAdmin` surface for
    roles/assignments/grants/membership, `assertAllowed`/`PermissionDenied`.
  - **adapter-sqlite**: built-in constrained tuple permission engine (fixed four-rule
    algebra, proof paths, grant expiry, org membership), per-scope migration journal
    (lazy on wake, crash-safe), per-operation transactions (writes and emitted events
    commit or roll back together), local at-least-once event dispatch with a kernel
    delivery journal and system-actor consumer contexts.
  - **contract-tests**: atomicity, migration-journal, dispatch exactly-once, and tuple
    permission suites — every adapter must pass all of them unchanged.
  - **Engines**: first releases of `@substrat-run/engine-workorder` (state machine, append-only
    time/material, fat completion events) and `@substrat-run/engine-invoicing` (event-consuming
    snapshot fakturaunderlag with provenance, immutable once exported).
