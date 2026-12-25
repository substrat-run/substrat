# @substrat-run/control-plane-api

## 0.292.0

### Minor Changes

- 1d32913: An app-defined connector may declare `oauth`: the platform runs its consent round (PKCE, one exact redirect address on the control plane, the connect state naming the person and the scope) and renews its token before injecting it, one renewal per connection at a time. Behind `APP_CONNECTOR_OAUTH`, set in no environment (#4806).
- 79daa62: Suspending an app turns its machine client off at its team auth-server, and the same client is on again whenever the app is live again (an unsuspend, or a restore after an archive made while it was suspended), with the same id and secret: nothing is deleted or registered anew. The suspend happens even when the auth-server cannot be reached, or it or its team is not active; it then answers 502 and the same request repeated finishes the client. A client an operator had disabled stays disabled after the resume. New issuer verb `PATCH /internal/machine-client` (`machineClientPause`).
- 8d3530d: Staff can call a read an app declares it serves to staff (#4737). An app names each one in `staffReads` on `mountPlatformSurface`. A read gets no `env` and no host, only the scope's read-only console (`sql`), so it cannot write through what it is handed. `sql` refuses what the console hides (`hiddenQueryRefusal`) and takes bound values (`scopeQueryParams`, on both hosts' `introspectScopeQuery`), so a value staff gave is never read as SQL. It is served at `GET /internal/staff-read/<name>` and listed at `GET /internal/staff-reads`. The control plane serves it at `GET /tenants/:tenantId/scopes/:scopeId/staff-reads/:name`. Only staff may call it. The control plane checks that the scope belongs to the tenant, and asks only at that one route, so no other `/internal/*` route can be reached through it. It bounds the time to 30 s and the answer to 1 MiB, holds back any answer that contains the platform credential, and writes an `appStaffRead` access-log row naming the staff member before the app is asked, then a second row with the outcome (`VerticalClient.staffRead`, contracts' `staffReadName` and bounds).
- 97e5d08: #4379: once a tenant is reaped, its own studio workspace is deleted too: every project's hosted repositories, sandboxes, chats and build records, with each project's conversation record deleted 30 days later. Never while the tenant is still deleting and can be restored. The builder checks with the control plane that the tenant is reaped and refuses anything else, refuses while a turn or a build runs, and the control plane retries until it is done; a team's own GitHub repository is never deleted. Staff can list what would go first with `GET /tenants/:tenantId/studio-workspace`.

### Patch Changes

- de00898: Deleting an app also deletes the scripts named after its slug (its serving script and each earlier major's), once nothing can need them, so the same slug can be pushed and promoted again; a promote that still meets such a script is refused with a 409 that says why.
- 770c5eb: One answer for an oversized delivery (#4806): a webhook call declaring a body over the bound is a 413 before anything is looked up, and one whose body runs past it is answered as an unknown connection is. `connectorWebhookResponse` builds the answer the route sends.
- 45c1d9e: Moving an app to a newer major shows the install review of that major first, in the move's own dialog: the roles and keys it holds, the registry rows beyond roles, what the install grants its admin, the hosts, connectors, dependencies and contracts it declares, the apps it names and the facts that could not be read (D-84, #3614). The move binds what was reviewed: it sends the reviewed version and the review's digest, and the control plane refuses with `install_review_stale` when a release published since would be bound instead. An unreadable review allows no move, and the dashboard route requires the review itself. Deploy the control plane before the dashboard: an older control plane rejects the new `review` field.
- Updated dependencies [b50cd80]
- Updated dependencies [ce347d4]
- Updated dependencies [1d32913]
- Updated dependencies [2e9f3c8]
- Updated dependencies [86114f7]
- Updated dependencies [a14fd1a]
- Updated dependencies [79daa62]
- Updated dependencies [4aa2521]
- Updated dependencies [8d3530d]
- Updated dependencies [97e5d08]
  - @substrat-run/contracts@0.283.0
  - @substrat-run/kernel@0.292.0
  - @substrat-run/control-plane-client@0.28.0

## 0.291.0

### Minor Changes

- ed1a82f: An app-defined connector may declare a webhook (`webhook: { scheme: 'github' | 'slack-v0', secretField, handle }`): the platform verifies the provider's call with a secret the app's code never reads, bounds its size (and, for `slack-v0`, its age), answers a repeat it still remembers without running it (up to a day for `github`, ten minutes for `slack-v0`, the last 500 per connection, so a landing must be safe to repeat), answers the provider and only then hands the app the verified delivery, landing what it answers per scope. Behind `CONNECTOR_WEBHOOKS`, off in every environment (#4806, D-100).
- ad3e82a: An app's own builder, signed in as a person, sets and takes back a named environment's settings, peer pairs, peer recordings and connector recordings; production, an environment holding a copy of production's data, a push token and another team are refused.
- 4523e1f: A tenant's connection can be shared with named scopes of its app (#4823, D-99): `PUT /tenants/:tenantId/connections/:id/shares/:scopeId` (only by the person who connected it), `DELETE` to take a scope off, `GET …/shares` to read the list, and `shareConnectionScope`, `unshareConnectionScope` and `listConnectionShares` on the client. A scope on the list binds the connection through its own on-request landing with its own options, as it binds a connection of its own, and the bindings read with `connections: true` answers it under `shared`, label and status only. A scope off the list is answered as if the connection did not exist. Taking a scope off ends its use at once: its landing key and binding are taken back there, and what it landed stays. Each change is a `shareConnectionScope` audit row (`HostAdmin.recordConnectionShareChange`). Nothing is shared by default, and an every-install landing is unchanged.
- e8a1f15: A schedule that was not due leaves no sweep-run row. A pass that ran nothing and failed nothing queued one `skipped` row per schedule per scope, and the directory stored each with its indexes. Only a run, a failure, a schedule switched off or held (now with its reason in the row), a bound connector with no sweeper and a freshness verdict that never landed are recorded now, plus one `skipped` schedule row about every ten minutes per scope so the dashboard still sees its sweeper (`schedulePulseDue`). The control plane drops a reason-less `skipped` schedule row from an older package, keeping that pulse. A scope's schedule-state row is written only when its time, status or call changed.
- ac5928e: Uploads straight to the customer's own storage, end to end, behind a switch that is off (#4315). A connector may declare `upload` beside `presign` (its provider's limits, whether it honours conditional writes, and one hook per S3 step: start, parts, status, complete, abort), carried as the new `upload` connector-call role. Host code moves an upload on with `uploadSourceItem`; the platform redeems each step's proof with the app's deployment, builds the key from the bound folder, refuses a folder connected read-only, judges every link it hands back with the headers the browser must send, resumes from what the storage says arrived, completes from ListParts with `If-None-Match: *` where the server takes it (and on a server without conditional writes plans every upload as parts, so nothing reaches the name before its last look), and lands the file through the binding's operation as `content: 'at-source'`. An upload the browser never finishes is aborted from its connection's own alarm; nothing the platform did not record is touched, and no finished file is ever deleted.
- 01e4e7e: K-64 (#4187): a deployment's capability record names the platform host build its upload carried (`platformHost`), the directory answers it by script (`deploymentPlatformHostOf`, `createDeploymentHostReader`), and the router reads it to decide whether a store proof's confirmation came from platform code, for the apps `STORE_PROOF_ATTESTED` names (off by default).

### Patch Changes

- a5ad15a: K-63: a call to an app's people master reaches only the install the tenant bound as its master. The `PEOPLE_MASTER_BINDING` switch and the answer by name it fell back to are removed: the directory, the routing read model and the drain refuse an unbound master (`master-unbound`) on every host, and a directory's peer answers published before this are computed again once. A promote now binds the people master as the install step does, whatever `PEOPLE_BINDING_BACKFILL` says; that switch gates only the staff backfill's writes.
- 035cd88: A release of a listed plugin that grows what the install review shows is ranked major, so a promote within its major is refused and the admin sees the widening at the move to a new major (D-84, #3615; owner question Q5 stays open and this is its recommendation). `pluginWidening` compares the manifest fields the review is computed from (`INSTALL_REVIEW_SOURCES`, which `InstallReviewFacts` is held to by its type) rather than a list of its own, so a standing grant added to a connector, a dropped `credential: 'injected'`, a public read, a registry export or an issuer scope each count. `classify` takes the version's stored manifest beside the three artifacts (`Artifacts.manifest`); a caller that holds none ranks as before, and an app is judged when either side's model says `plugin: true`. A base version that recorded a manifest but no artifacts (pushed before they were kept, or while private) has its manifest compared with the head's on its own instead of not being judged at all; a base with neither is refused as not judgeable when the head is a plugin. A plugin that drops a declared `outbound` list (an empty one included) is ranked major too, since an undeclared list leaves egress unenforced; and a head with no readable manifest over a plugin base that recorded no artifacts is refused rather than passed.
- Updated dependencies [ed1a82f]
- Updated dependencies [4523e1f]
- Updated dependencies [e8a1f15]
- Updated dependencies [a5ad15a]
- Updated dependencies [035cd88]
- Updated dependencies [4454e00]
- Updated dependencies [ac5928e]
- Updated dependencies [ac5928e]
- Updated dependencies [01e4e7e]
  - @substrat-run/contracts@0.282.0
  - @substrat-run/kernel@0.291.0
  - @substrat-run/control-plane-client@0.27.0

## 0.290.0

### Minor Changes

- 6eb82da: An app's Settings tab lists the outside apps that may call its API for a person who signs in, edited by whoever may change the app's sign-in settings. The dashboard registers the app's API at its team auth-server beside its MCP endpoint, and delivers the list there, only when that auth-server says it enforces the list and the person's consent; an older one gets the MCP endpoint alone, and the list applies once it is updated. A configure through the control plane now answers what the instance says it enforces (`enforces`), and a configure with no entries only asks.
- 103d2e7: Reads at the customer's storage (#4315), behind the switch that is off: one person's hourly share of an install (600 read links, 300 `process` calls) is also counted across every scope of the install when a proof is redeemed, so a person in many scopes cannot use up the install's hour alone. `SourceReadRelayOptions.withinPersonCap` asks it; over it the answer is `rate_limited`.

### Patch Changes

- 37f61d0: The control plane's `deploy-build` line, and a few operator lines beside it, carry a short `message`, so the staff logs search finds them.
- 4609b97: K-68: the fleet's connection list (`GET /connections/health` naming no tenant) has its own switch, `DIRECTORY_CONNECTION_LIST`, off unless set. Under `compare` the directory's copy answers and the lake's list is compared after the answer, at most one comparison at a time and one a minute per isolate, each given 20 s, the difference logged as counts. Under `lake` the lake answers, as `DIRECTORY_FLEET_LISTS=registry` used to make it. `DIRECTORY_FLEET_LISTS` no longer moves the connection list.
- d837ebc: #4137: seating a role at a scope whose type does not declare it is refused with `reason: role_not_on_scope_type` (`ROLE_NOT_ON_SCOPE_TYPE`, `roleNotOnScopeType` in the kernel), on both hosts. `/internal/reconcile` answers name the version the deployment runs (`x-substrat-running-version`, from `SUBSTRAT_VERSION_ID`). A `provision-reconcile` intent refused for that reason by a deployment stating it runs the due version now ends on its first attempt instead of retrying a hundred times; its error quotes the app's refusal as one capped line. A refusal from a deployment on another version, or one that names none, is retried as before. A reconcile run from the tenant's alarm stops for the same reason instead of backing off. Any other refusal still retries. The failed intent records `{ outcome: 'cannot-reconcile', versionId, reason }`, so the scope does not ask again on that version; the next promote asks afresh.
- Updated dependencies [6eb82da]
- Updated dependencies [d837ebc]
- Updated dependencies [103d2e7]
- Updated dependencies [653ae21]
  - @substrat-run/contracts@0.281.0
  - @substrat-run/kernel@0.290.0

## 0.289.0

### Minor Changes

- 6d2532f: A connection's grant can name one entity of the scope instead of the whole scope (#4857): the connection holds the key on that entity and what lies beneath it, by the walk a person's narrowed grant takes, and is refused everywhere else in the scope. The entity's existence is not checked. A grant without an entity means what it did. The directory records a narrowed grant in a table of its own, which older code never reads, so a rollback cannot deliver it as a scope-wide grant, and a reconcile takes off a narrowed key no record holds any more. A scope binds its own connection on one entity through a route of its own, `/internal/connections/bind-entity` (`bindConnectionOnEntity`), which an older platform answers 404 with nothing granted; the scope-wide bind refuses an entity rather than dropping it. The checks before a bind, a sweep or a write-back no longer count a key on one entity as held on the scope.
- af4c31f: Short-lived read links to one file kept at the customer's own storage (#4315), behind a switch that is off. An app declares `sourceReads` and mints a single-use proof in an operation with `ctx.sourceItems.mintRead`, recorded in a new `_substrat_source_reads` spine table on both hosts (kept 90 days). A connector may declare a `presign` role; host code asks with `presignSourceItem` and opens a file with `mountSourceItemOpen`. The platform redeems the proof with the app's deployment, checks the minter's key again, judges the item inside the bound folder and the link itself, and chooses the response headers from the file name. `fileSourceChange.content` gains `'at-source'`. `PERMISSIONS.md` shows an app's source reads.
- ca17eeb: The header check for read links to a file kept at the customer's storage (#4315), behind the switch that is off. A connector's `presign` definition gains a required `sample` hook (the new `presign-sample` role) naming one file under the bound folder. The platform signs that file with test header values, reads one byte from the customer's server under the typed-host rule of D-98 with no redirect followed, and records on the connection whether the server honours the headers. It runs when a folder is bound, when the connection is tested (shown as "Files open in a browser"), and from a read whose pass is missing, older than 7 days or for an earlier address. A browser link is issued only after a pass.

  The check is recorded per host a link names, so in virtual-hosted style each bucket's server is checked apart, and the check's values are made of its nonce.

- ed557c0: Reading a file kept at the customer's storage on the app's server (#4315), behind the switch that is off. A connector may declare `process: { tasks, run }`: the app mints a proof with `audience: 'process'` and calls `processSourceItem`, and the platform runs the task as the connection and lands what it answers through the binding, once the item is judged inside the folder. Read links and `process` calls are capped per person (120 and 60 a minute, 600 and 300 an hour) and per install (6 000 and 3 000 an hour), answering `rate_limited`. A mint for a call another app or an agent makes for the person is refused, an MCP tool answer that carries a read proof is withheld from the agent, and a connector declaring `presign` without a secret to sign with, or `process` without a binding, is refused. The presign route refuses a proof minted for `process`.
- 246ded4: Staff can backfill the builder-studio projects removed before a removal marked them for deletion (`POST /builder-studio/removed-projects/backfill`): a dry run by default, a project marked only when no studio workspace of its team still lists it, its 30 days counted from the run, and each page written to the admin log (`backfillStudioRemovedProjects`). Staff drop a mark made by mistake with `POST /builder-studio/removed-projects/:projectId/keep` (`keepStudioRemovedProject` on the admin log), and the daily purge asks the team's agent and every admitted scope's again before it deletes. `HostAdmin.studioAdmittedScopes` lists a tenant's scopes with a studio admission on record, and `ControlPlaneClient.studioAdmittedScopes` reads them.
- 1aea606: Staff can erase one person's words from the builder studio: their messages in the studio's record, and their entries and automatic chat titles in the team agents' chat histories. A dry run first counts them per project, then the erasure runs a bounded share at a time and is repeatable (`POST /builder-erasures`). Every run writes an `eraseBuilderSender` admin-log row with counts only (`HostAdmin.recordBuilderSenderErasure`, contracts' `builderSenderErasureAudit`). engine-assistant gains the in-scope `senderMessages`, `unattributedMessages` and `eraseSenderMessages`, and the `assistant.sender-erased` event.

### Patch Changes

- bc0485f: Where `DELIVERY_BROKER_PEER` gives a scope's queued peer calls to the delivery broker, a call the broker owns stays its own, retries included. A drain that holds nothing else for the broker (the broker's kick, and the drain object's return for what one left pending) leaves a young `peer-invoke` intent to the broker's peer receiver (`brokerPeerHold`), and runs one only when the broker's live receiver names it in its ask (`peerCall`). That is the way back from the peer receiver, and also how a call handed off before the scope was told `peer` gets delivered. The scope's own kick as it goes live holds no peer call. With the switch off, nothing changes.
- 96d17b4: A named environment is bound for a contract as its app's install is, to its pair and never to production (D-83, D-89). `scopeContractBindingsIn` answers a scope's contract bindings: an install's are the tenant's own rows, and a named environment's scope is bound, for the same contracts, from every environment of a bound app whose pair it is, read by the edge rule its calls already follow. Both hosts' `contractBindingsTo`, a cut-over tenant's object and the event relay read it, so a call, a queued write and an event taken through a use reach an environment's pair by the contract, and nothing is stored for it. An environment's binding never takes more personal data, or acts as the person more, than production's install's use does, and the relay lists an environment's bound subscribers from its pair. Whatever moves production's binding (made, narrowed or cleared, its caller's version, its caller archived or returned, a pair) re-seats the environments bound from it: the pure host in the same call, the hosted directory on the tenant's due work, whose alarm runs the environment's seat (`environmentScopesOfAppsIn`, `environmentScopesBoundFromIn`). Hosted, an environment is bound for a contract only while the tenant's reconciles run from its alarm (`RECONCILE_OWNER`); with it off the directory and the relay bind a named environment for no contract, and a define or a serve of an app taking part in a contract binding says so (`ENVIRONMENT_CONTRACT_BINDINGS_WAIT`).
- 7d1caf4: The platform's routes module answers a routes facet that does not answer at all, because its code throws as it is loaded or outside its handlers, with a `500` problem document that carries none of the app's error text, and logs the error. Before, the throw left the script and the runtime answered with its own exception page. It is supplied only behind `ROUTES_FACETS`, which is set in no environment.
- 0a8ebea: D-88: a team held at the serving ceiling has its background work wait as a paused team's does. `HostAdmin.backgroundHoldOf` reads the tenant's own row for the later of its pause and its hold, in one read, and the schedule pass, the connector sweeps and inbound mail's delivery skip the tenant through it, leaving the work due. The platform-request drain reads the same while `BILLING_ALLOWANCE_PAUSE` or `BILLING_SERVING_CEILING` is on. A hosted app's scopes are delivered the hold with their lifecycle (`ScopeLifecycle.heldUntil`, moved with the tenant's revision), which holds their background doors and refuses no write. With both switches off nothing is held and nothing extra is read.
- Updated dependencies [39f9424]
- Updated dependencies [6d2532f]
- Updated dependencies [741077c]
- Updated dependencies [96d17b4]
- Updated dependencies [78e829d]
- Updated dependencies [0a8ebea]
- Updated dependencies [af4c31f]
- Updated dependencies [ca17eeb]
- Updated dependencies [ed557c0]
- Updated dependencies [246ded4]
- Updated dependencies [1aea606]
  - @substrat-run/contracts@0.280.0
  - @substrat-run/kernel@0.289.0
  - @substrat-run/control-plane-client@0.26.0

## 0.288.0

### Minor Changes

- 75a34a0: A hosted build's release is measured, and a release past half of what the builder accepts is filed for staff once a day (`builder.release-size`), before it is refused or a memory reset takes the build (#2931).
- defc3e5: An app's declared issuer scopes (`substrat.issuerScopes`) are now part of its permission surface. `substrat push` carries them in the registry the permission digest covers, and the control plane refuses a push whose declaration and registry copy disagree, so a version that adds or drops a scope cannot be promoted without the permission acknowledgement. The promote diff names each scope gained or lost, in `substrat promote`, the dashboard's promote dialog, Permissions tab and release ledger, and the console. A promote or rollback that moves the scopes settles the machine client of every install it moved in the same request, so a narrowing is taken from the client at once; the answer reports it as `machineClients`. An app that declares issuer scopes needs this CLI to push.
- 8683815: A model call a vertical never reports can be metered from AI Gateway's count (#3322), behind `MODEL_USAGE_BACKSTOP`, which no environment sets. With it on, the model reconciliation records each `gateway-only` day of a (tenant, scope, model) as one ledger line: the gateway's input and output tokens, priced from the platform's rate card under the scope's own vertical (`runModelReconciliationPass`'s new `backstop`). Only a (tenant, scope) day with no ledger line for any model is counted, read again just before the write, and the drain drops a line that arrives for a scope-day already counted this way (`modelUsageHandler`'s new `backstop`), so no call is counted twice. The platform's own model callers, the dashboard's AI explanations and Ask among them, are never counted (`PLATFORM_MODEL_VERTICALS`). Only Workers AI is billed this way; a rate with tiers records the line unpriced. Off, a gap is only filed, as before.
- 58ae1d0: Staff can read who holds which role in an app's scope and take back one named seat (#3721): `substrat scope seats <scopeId>` lists each seat with the holder its role records (`unrecorded` for a role stored before holders were recorded), and `substrat scope unseat <scopeId> --principal <id> --role <key>` prints the role's seats and takes back the one named, in the app's own deployment. It never takes the owner of record's seat in the owner's role, nor their last seat; a seat in a role stored `holder: 'system'` is taken only with `--system-held`; each take-back is audited as a member change (`take-back`). New staff-only routes: `GET /tenants/:tenantId/scopes/:scopeId/role-seats` and `POST …/role-seats/take-back`; on the app, `/internal/role-seats` and `/internal/role-seats/take-back` (an app pushed before them answers that it must be pushed again). The refusal of a system-held role whose seat predates recorded holders now names the two commands.
- cf532aa: A scope can list its own live connections, bound or not (#4828): `listOwnConnections({ controlPlaneUrl, tenantId, scopeId })` in `@substrat-run/vertical-host` answers each one's `connectionId`, `provider`, `label`, `createdAt` and whether it is `bound`, so an app can find a credential an earlier disconnect left and revoke it. It is the bindings read asked with `connections: true` (`ownConnectionSummary` in `@substrat-run/contracts`), on the same route and with the same refusals. It never answers the credential, a revoked connection, the tenant's connections or another scope's.

### Patch Changes

- 79ba2a1: adapter-cloudflare: the egress gate takes an optional `tenantPolicy` port that narrows the declared hosts for the tenant its props name, and refuses with nothing sent when that tenant is unproven or the policy cannot be read; no deployment passes it.
  control-plane-api: the packaged egress gate carries the tenant policy port.
- Updated dependencies [a62439e]
- Updated dependencies [5fe70ba]
- Updated dependencies [75a34a0]
- Updated dependencies [defc3e5]
- Updated dependencies [fd57ead]
- Updated dependencies [58ae1d0]
- Updated dependencies [d0f05f9]
- Updated dependencies [cf532aa]
  - @substrat-run/contracts@0.279.0
  - @substrat-run/kernel@0.288.0
  - @substrat-run/control-plane-client@0.25.0

## 0.287.0

### Minor Changes

- b12ef4f: An app that declares `substrat.issuerScopes` gets its machine client at its own team auth-server, registered the way its sign-in client is: at install, on an Identity change and from the Apps list for installs that came before. The control plane reads the scopes from the version the app runs and the issuer from the app's recorded sign-in (an auth-server of the app's own team only), and delivers the client id and secret to the app alone, as `substrat:machine`. No answer carries the secret. A repeat keeps the same client and secret, a declaration that is dropped removes the client, and deleting the app or moving its Identity removes it at the issuer it leaves. New tenant routes: `POST` and `DELETE /tenants/:tenantId/scopes/:scopeId/machine-client`.
- e2ca65c: D-90: a queued peer call can be delivered by the delivery broker instead of the platform's drain, behind a delivery mode with `peer` that no hosted scope is told yet. `peerIntentReceiver` and `PEER_RECEIVER` in the kernel, a `peer` subscription on both brokers, `brokerPeerContractSuite`, and `brokerPeerDelivery` / `runIntentStep` in the control-plane API. The drain stays the default path.
- 1e4ce35: D-90 (§5): the hosted transport for a queued peer call the broker delivers itself. The platform broker's peer receiver asks the control plane to deliver one call (`peerIntent` on the drain door, `brokerPeerAsk` / `brokerPeerAnswer` in contracts), which runs the drain's own step for it, behind the control plane's `DELIVERY_BROKER_PEER`, off by default. A call the broker delivered records `deliveryPath: 'broker'` on its receipt, and the readiness read counts it.
- 544ca3a: connector-scripts.md §5.1: a `reconcile` placed on a connector's script lands through a door the router signs (K-58) for the call's script, tenant, scope, connection and record, kept in the connection's own state and closed when the call answers. Each landing carries its own nonce and lands once (`connectorLandingDoorClient`, `landThroughDoor`). As for a probe or a send (D-81), a reconcile reaches a script only where the script declares it enforces a binding carried in the call, which the reconcile carries. Off everywhere: no registration declares the placement and the door's bindings are set in no environment.
- e033bb3: connector-scripts.md §5.2: a `send` placed on a connector's script carries a nonce the platform claims in the connection's own state, bound to the digest of the call's canonical body (`connectorScriptCallBody`), and the script's door consumes it once before it sends (`ConnectorSendNonceGate`, through the egress worker's `connector.substrat.internal` line). A replay, an expired nonce, another body, another connection and a consume after the call answered are refused. The router admits a send to a script only with a nonce and frames its attachments. As for a probe (D-81), a send reaches a script only where the script declares it enforces a binding carried in the call, which the send carries (`credentialBinding`). Off everywhere: no send is placed on a script until a registration declares one and `REMOTE_CONNECTORS` names it, and the egress worker's door is bound in no environment.
- 01f927c: A routed event to a vertical-defined connector goes through the scope's own connection bound to it, so an own connection left unbound (after an account change) no longer shadows it, and an event may name one of several bound connections by a top-level `connectionId` in its payload; naming one the scope has not bound is refused in the same words whatever it is. An event that names none from a scope with several of its own bound is dispatched exactly as before, with a warning naming the app and the count.
- 26fb7ea: D-83: a named environment's scope is seated as an environment's when its name is defined, on every serve and by `substrat scope provision` (no longer refused 409 for having no owner of record), so a clean-room environment's declared peers hold grants and a call from the same-named environment of a peer app is answered. Its peers are seated no further than the app's install holds them: `peerSeats` takes a cap (`peerSeatCapOf`), a peer status row carries the keys it holds (`held`), and the seat is a route of its own, `/internal/environment-seat`, which a host answers only when it can apply the cap (`appliesPeerCap`), so a deployment whose packages predate it is refused with nothing seated. The cap is stored in the scope and bounds what its peers hold, so the next seat takes back a key the install lost and gives back one it regained (`capPeerDeclarations`). A move into a facet and back carries the source's cap with the scope.
- d8a2234: D-91: the platform's exits name the scope that calls (`x-substrat-egress-caller`, replacing whatever the app wrote), the uploader marks the egress gate binding `isolated` only for a release whose main module is a trusted platform host build, and the fence re-reads that build's state and asks the directory (`gatedCaller`) for the caller's app and kind before it passes a call or injects a credential: a revoked build is refused, an unknown one is inert. All behind `PLATFORM_HOST` and `GATED_FENCE`, off by default.
- f52b6a2: D-89, Q5: a push that still writes `substrat.calls`, `substrat.people` or an import naming its sender is warned with the exact `dependencies` that replaces it, on both push routes. `refuseOldSpellings` refuses such a push instead; it is off by default, and no stored version stops. `GET /old-spellings` (staff, bounded) lists which running versions still write one, reading calls, people, imports by sender and delegations by app, and saying what it cannot read. `oldSpellingsOf` and `replacementDependenciesOf` in contracts are the one reading.
- 1890afb: `substrat.entry.platformHost`: `substrat push` ships the platform's own host the app pins as its main module, with the app's declarations as data and no script of its own, to a plane that lists `platform-host`; the uploader takes it behind its own switch, off by default (RFC §6.4).
- 70a4df5: R2 joins the platform's Cloudflare costs (#3316): each bucket's peak stored bytes and its class A and B operations per day, a tenant's own file bucket charged to that tenant and every other bucket to the platform, at list price before the free tier, with R2 Standard storage at $0.015 a GB-month until 2027-03-14 and $0.0185 from 2027-03-15. Measured only: no tenant's price, allowance or gate counts it. A day whose R2 read failed, or was read before R2 was, shows R2 as not read, never as $0, and the daily pass reads its R2 again while Cloudflare still answers for it (31 days). The console shows it in the cost chart by dimension and beside the script fee.
- 1c28bc4: A scope can end its own connection (#4828): `requestConnectionRevoke(ctx, { connectionId })` in `@substrat-run/kernel` asks for it after the operation's own check. The drain takes the binding's landing key back, drops the binding, takes back every other key the connection holds on the scope, and revokes it, which deletes the sealed credential and the connector's state; the row and its audit entry stay without the credential. The revoke's audit row names the person who asked (`revokedBy`, a new optional argument of `HostAdmin.revokeConnection`) beside the relay actor. A binder that cannot unbind does not hold the revoke back: its key is taken back and the binding left is recorded as a failed binding change. Only a connection the scope owns is reached: the tenant's, another scope's and an unknown one are refused alike. A repeat answers revoked again. The app hears `connection.revoked` only once the directory reads the connection revoked, and `connection.revoke-refused` otherwise. Both adapters now refuse a connector-state write for a revoked connection, so a sweep still running when it was revoked leaves no state behind.
- 692ecdb: Staff can mark a team not billable (D-88, amended 2026-12-24). The platform-granted `not-billable` entitlement carries no plan and an optional end; the reason is kept only on the admin-log row, through the new audit-only `note` on `grantEntitlement`, which no grant stores and `GET /admin-log` shows only to staff. Ending a mark is a row of its own, so who ended it is recorded beside who set it. The staff routes `/tenants/:tenantId/billing/not-billable` set and end it, and so does `substrat billing not-billable`. Every place that judges a payer asks `readPayerStanding`; a mark is not a card for the second-team limit. The console shows the mark on the tenant page, the tenant list and Meters, and the dashboard's Billing tab says the team is not billed. The mark counts in no licensing meter (`foldMeterReading`). A card granted or a mark set releases the hold and pause of every tenant the payer pays for, even when the payer's own row already reads clear.
- d99e9f2: `syncConnections` (and `/internal/connections/sync`) takes an optional `connectionId`: only that binding is polled, and only its own last minute refuses the call, so a scope can sync one of two bindings of one provider. A connection that is not of the provider and bound to the scope answers 404 in the same words whatever it is.

### Patch Changes

- 1b7cfd5: A card or a not-billable mark releases a team's serving hold and background pause only while it is held: a `payment-method` grant whose `expiresAt` has already passed no longer releases them until the next check.
- b629a68: The Auth Server's platform sign-in self-heal says it is made on the proven caller alone (`SOCIAL_RELAY_SELF_PROVEN_HEADER`). The control plane refuses such a call it cannot prove, and an upload no longer counts a bundle carrying the mark as making the `social-relay-self` up-call on the shared credential (K-58 step 7).
- Updated dependencies [b12ef4f]
- Updated dependencies [e2ca65c]
- Updated dependencies [1e4ce35]
- Updated dependencies [544ca3a]
- Updated dependencies [e033bb3]
- Updated dependencies [42c252d]
- Updated dependencies [accc763]
- Updated dependencies [26fb7ea]
- Updated dependencies [d8a2234]
- Updated dependencies [a352869]
- Updated dependencies [fbe3bb9]
- Updated dependencies [e2a4ca1]
- Updated dependencies [f52b6a2]
- Updated dependencies [6376985]
- Updated dependencies [1890afb]
- Updated dependencies [70a4df5]
- Updated dependencies [9ba20da]
- Updated dependencies [1c28bc4]
- Updated dependencies [9e30a6f]
- Updated dependencies [b629a68]
- Updated dependencies [692ecdb]
- Updated dependencies [8b85ddc]
- Updated dependencies [d99e9f2]
- Updated dependencies [a7ba5b2]
  - @substrat-run/contracts@0.278.0
  - @substrat-run/kernel@0.287.0
  - @substrat-run/control-plane-client@0.24.0
  - @substrat-run/oidc-rp@0.20.0

## 0.286.0

### Minor Changes

- 1dc613c: Staff can open one admin row's whole archive in the lake (`GET /directory-lake/admin-archive/:id`): the newest version's sealed copy only, or its projection with why it cannot be opened. An opening of the admin archive leaves its access row also when it throws.
- 7a83f97: D-88: while a team's background work is paused at its free allowance, the platform-intent drain leaves its app's mail, connector calls and queued peer calls pending, unsettled and spending no attempt, and runs each once on the first drain after the pause ends (`backgroundPause` on `drainScopePlatformRequests`, `drainAllowancePause`, `allowancePauseHolds`). Every other kind runs as before, and the sign-in issuer's and the billing app's scopes are never held. The tenant's pause is read only while `BILLING_ALLOWANCE_PAUSE` is on, once per drain, so a team that is not paused drains as it did.
- db39f7e: D-81: a serve always refuses a version whose connector binds a secret to no host; the `unboundCredentialServe` option is removed. The control plane enforces every platform connector's credential binding unless `CREDENTIAL_BINDING_OBSERVE` names the provider, which replaces `CREDENTIAL_BINDING_ENFORCE`; leaving the setting out enforces every provider.
- 364ca9d: D-84: bundle admission is the only path; the `bundleAdmission` option and `BUNDLE_ADMISSION` are removed. A release the platform built is admitted on publish, any other version waits for staff to approve its exact bytes, a version with no digest is admitted by nobody, and an upload whose bytes read back differ from those stored at its push is refused.
- 52b7dda: A release whose scopes run as facets is uploaded with the platform's own exit to the egress gate (`SubstratFacetEgress`, named by contracts' `PLATFORM_FACET_EGRESS_ENTRYPOINT`), exported by the platform entry over any export of that name in the app's entry. Nothing reaches it until a deployment switches its facets onto the gate (`SUBSTRAT_FACET_EGRESS=gate`), which no upload does.
- b177de0: The control plane can point a named app's scope facets at the egress gate (`FACET_EGRESS_APPS`, set in no environment): the uploader writes `SUBSTRAT_FACET_EGRESS=gate` on such an app's release that carries a scope facet, and refuses the upload when no gate is bound with the version's declared hosts or the release carries no facet exit.
- 3f108ef: K-58 step 7: `platformSignedFetch` takes a `withhold` answer per call; when it answers true the call goes on the envelope alone, without the shared platform credential, and one that cannot be signed is refused. The control plane's `WIRE_LEGACY_WITHHOLD` (`off`, `canary:<app>` or `fleet`; off by default) answers it for the scripts of an app it names that hold a platform value of their own. On both signers, a value the setting refuses still withholds nothing, and now warns once per reason, never naming the value.
- 91c16d6: A promote onto a release that takes its people from another app settles each install it moved as the install step would (the tenant's one live install of the master, or a held binding recorded as the master's). It writes only where `PEOPLE_BINDING_BACKFILL=on`; elsewhere it writes nothing and answers what it would bind (`peopleBindings.dryRun`, `wouldBind`). Either way the answer, printed by `substrat promote`, lists the installs whose tenant must still choose. The owner seat says when an install owes that choice (`peopleChoice`), and the dashboard's app page shows it.
- f8dac6c: A named environment's queued peer call to an app it has no pair of, but holds a recording of, is placed through the router like a paired one, so the router answers it from the recording (behind `ENVIRONMENT_QUEUED_PEER_CALLS` and the router's `ENVIRONMENT_RECORDED_PEER_CALLS`, both off by default).
- 1b41c5d: `createControlPlaneApi` takes `waitedDeploys: 'refuse'` (D-66), off by default: a deploy whose client does not ask to have the build accepted is answered 426 naming the CLI release that does, and nothing is built.
- 33f1325: Staff can take back one per-entity grant from the control plane (#4586): `HostAdmin.revokeEntityGrant` on both hosts, `DELETE /tenants/:tenantId/scopes/:scopeId/entity-grants` (staff and the platform service only), and the staff client's `revokeEntityGrant`. On the shared control plane the revoke is made in the app's own deployment over `/internal/entity-grants/revoke`; an app built before it is refused `unavailable` until it is pushed again. A K-21 tombstone, idempotent, and audited as `revokeEntityGrant`, which the console's review queue and the dashboard's activity now show.
- 860a552: With the control plane's `STORE_LOADED_ISOLATES` on, a store driver's release is also canaried under the supervised store entry, in `scopeStoreLoadedCanaryScriptName(driver)` beside today's canary, before any app's script moves; the fleet rebuild and a guarded revoke keep it too (D-70, part 3). Off, nothing reads or writes that script.
- c6bf630: A store driver behind the supervised store entry keeps its alarm: `ctx.storage.setAlarm` works as before, and the supervisor holds the object's one alarm (D-70, part 2). Still off unless the control plane's `STORE_LOADED_ISOLATES` is on.
- 56792c3: A store driver can run in a loaded isolate of its own, with no network and an empty env, as a facet of its store object (D-70, part 1): `withSupervisedStoreEntry` and the supervised store entry, behind the control plane's `STORE_LOADED_ISOLATES`, off by default and reaching only a store script's first upload. Today's entry refuses an object the supervisor served. `storeDriverReleaseDigest` is also exported from `@substrat-run/contracts/store-release-digest`.

### Patch Changes

- 0353743: A suspended app may clear its peer binding, and still never make, move or change one (`peerBindingCallerMay`), so a team delete can release two suspended apps bound to each other. Binding an app's contracts again without a choice keeps the install it already holds instead of asking for one.
- 823d9c7: A push never reaps or empties a named environment: `--refresh` on one is refused, and so is a push while an operator has it suspended or archived. Its data goes only with `substrat environment rm <name> --delete-data`. A tag named an environment while a push runs is judged again in the push's own writes: its reap claim and an expiry on an environment's preview are refused in the directory write, and naming a preview a push has claimed is refused.
- f996fbd: A named environment given connections of its own now sends its own mail through its own mail connection, and its scope is reconciled as soon as its own connection is stored, with no switch: `ENVIRONMENT_OWN_MAIL` and `ENVIRONMENT_OWN_CONNECTION_RECONCILE` are gone.
- 744db73: adapter-cloudflare: behind `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` (off by default, bound by nothing yet), a scope's own alarm makes the executor first attempts an operation's tail missed, a grace after their event, and the sweeper's pass reads none (K-69, K-74).
  control-plane-api: the supplied sweeper is re-emitted with the scope alarm's drain flag.
- f51e41b: `substrat preview create --keep-world` keeps a seeded preview's world as it stands when its build never recorded its end, and builds nothing. keepWorld keeps only what a build left: with no build left open the push is refused and nothing is seated, built or changed (a preview never seeded is not seeded by it), a fresh preview is built as any is, and a build left open with nobody seated is built under a key of its own. A deployment from before keepWorld, read only by its unknown-field refusal, is answered with the vertical-host release that takes it.
- 17ef104: A container pass's public read that fails names its host alone, never its address, and a HEAD is no longer refused for the length it announces.
- f8706e1: An app's deployment now holds the platform's other scope doors to the tenant they were made for, as it does the revokes: a connection's grant (`/internal/connector-grant`) and revoke (`/internal/connector-revoke`), the schedule kill switch (`/internal/system-switch`) and the capability read (`/internal/capabilities`). A call naming a scope the deployment does not hold for that tenant, or one with no tenant on record yet, is refused with a 409 before anything is written or read. The tenant rides an optional body field (a query parameter on the read), so an app built before it drops it and answers as before, and a control plane built before it is answered as before.
- fe6bf0c: A promote's people-master step that a failure stops partway still answers the bindings it wrote before it, the install it failed on and the installs it did not try (`peopleBindings.notTried`), and `substrat promote` prints all three.
- 6a50d9b: A container's public-read view counts a bucket's bytes once, not once per point the provider answers it in, and counts budget refusals, which carry no bytes, instead of reading them as 0 (the count and the bytes are now asked in two queries).
- c5c3d70: An app's deployment now holds a platform revoke to the tenant it was made for. A revoke of a per-entity grant (`/internal/entity-grants/revoke`) or of a capability (`/internal/capabilities/revoke`) naming a scope the deployment does not hold for that tenant is refused with a 409 and revokes nothing, where it used to act on the control plane's word alone. The capability revoke's tenant rides the query (`?tenantId=`), so an app built before it still revokes, and a control plane built before it is answered as before.
- 7f75584: K-58 step 7: the router's `WIRE_LEGACY_WITHHOLD` (`off`, `canary:<app>` or `fleet`; off by default) sends an app it names every route and call on the envelope alone, with neither shared legacy value, and refuses one it cannot sign. Contracts exports the rollout setting's one reading (`wireRolloutOf`, `wireLegacyWithheldFor`), which control-plane-api's `wireKeysRolloutOf` now is.
- 19675b5: A guarded store driver revoke reads the supervised canary script (`scopeStoreLoadedCanaryScriptName(driver)`) whatever the control plane's `STORE_LOADED_ISOLATES` says, and refuses with a 409 while one left behind after the switch was turned off still runs the release being revoked (D-70).
- 9605f74: A seeded preview's scope keeps the world build it began until it completes (`world_build` in `_substrat_meta`), so a seating whose answer was lost, or a push racing another's build, is refused (`WORLD_BUILD_RUNNING`, `WORLD_BUILD_FAILED`) rather than read as built. A completed build's close is tried again by the same instant, a named environment is never discarded for an open build, and a push with `keepWorld` closes one without building, keeping every record.
- 4115155: A seeded preview whose sample world's build does not finish is discarded rather than left reading as built: the door answers `WORLD_BUILD_FAILED`, also for a build asked over people already seated, and the control plane suspends the preview so the next push starts from an empty one.
- Updated dependencies [0353743]
- Updated dependencies [db39f7e]
- Updated dependencies [823d9c7]
- Updated dependencies [52b7dda]
- Updated dependencies [b177de0]
- Updated dependencies [f51e41b]
- Updated dependencies [e5d8d49]
- Updated dependencies [91c16d6]
- Updated dependencies [fe6bf0c]
- Updated dependencies [7f75584]
- Updated dependencies [1edbb2a]
- Updated dependencies [33f1325]
- Updated dependencies [860a552]
- Updated dependencies [56792c3]
- Updated dependencies [9605f74]
- Updated dependencies [4115155]
  - @substrat-run/kernel@0.286.0
  - @substrat-run/contracts@0.277.0
  - @substrat-run/control-plane-client@0.23.0

## 0.285.0

### Minor Changes

- a67af49: A plugin built in the studio for one place is published only if the app still lets its builder build there: the app is asked again just before the publish. If it says no, or does not answer in five tries, nothing is published.

### Patch Changes

- Updated dependencies [a67af49]
- Updated dependencies [27e0ee9]
  - @substrat-run/contracts@0.276.0
  - @substrat-run/kernel@0.285.0

## 0.284.0

### Minor Changes

- 3e1fdd1: A connector sweep or a schedule with no success for 24 hours while it was attempted now shows in the console and, for a connection, on the integration in the dashboard (`GET /failing-syncs`).

### Patch Changes

- 278aeee: A connector sweep no longer reads a provider for an app that is archived or otherwise not active; it starts again by itself once the app is active.
- df25a54: The platform-request pass names the scopes whose drain failed, and an expiring snapshot fork its deployment refuses no longer fails every pass (#4140).
- 8a13764: The MCP endpoint speaks protocol revisions `2025-11-25` and `2026-07-28`, and asks a caller to sign in before it judges the version. The invocation line names the version, method and error code of an MCP request.
- c8375c3: A preview acts as the app's service accounts: each push gives it the ones production recorded, and one the pushed version adds is made for the preview. Before, every route that acts as a service account answered 503 on a preview. The app's production version must run this release first.
- 2d94f66: A promotion-history row from a retired channel no longer stops the archive-script retention or the pruned-marks route. Both keep every version such a row names. `HostAdmin` gains `listStoredChannelHistory`, the history as stored.
- bc1c317: Speech-to-text usage sums to the list price of all the audio sent (#4724). Each line now carries the rate it was priced at (`listUsdPer1TUnits`), and the usage summary prices the summed quantity once instead of adding rounded lines, so many short clips are no longer $0. Lines recorded before this keep their recorded price. An app picks it up when it upgrades `@substrat-run/vertical-host` and is pushed again.
- Updated dependencies [278aeee]
- Updated dependencies [6d3c8bb]
- Updated dependencies [df25a54]
- Updated dependencies [3e1fdd1]
- Updated dependencies [8a13764]
- Updated dependencies [2192b57]
- Updated dependencies [c8375c3]
- Updated dependencies [2d94f66]
- Updated dependencies [f20b754]
- Updated dependencies [bc1c317]
  - @substrat-run/kernel@0.284.0
  - @substrat-run/contracts@0.275.0

## 0.283.1

### Patch Changes

- 67b6d53: A team that manages other tenants can no longer be deleted or reaped while any of them is not deleted; the refusal names them. No tenant can be created or un-deleted under a deleted manager.
- 4c0fa16: The sentences naming an app that keeps no nonces no longer say an auth server never does: it now registers a store of its own

## 0.283.0

### Minor Changes

- 51c846e: Staff can mark an app's versions whose stored script is already gone from Cloudflare as pruned, and take the mark back. It is a dry run unless asked to write, and it deletes nothing.

### Patch Changes

- 2a1959f: The staff cost view prices the Workers for Platforms script fee on the count Cloudflare reports, less the plan's 1,000, not on the platform's catalog, which still counts scripts deleted straight at Cloudflare. Stored days follow at once, since they are priced when read; a day without Cloudflare's count shows no fee. The console's cost chart gains "Not billed", per tenant and beside Cost and Billed. No price changes.
- 0c27348: The staff cost view shows a tenant's share of the script fee per day, and lists a read day that has no script count, so the notice about a missing Cloudflare count always appears.
  - @substrat-run/kernel@0.283.0

## 0.282.0

### Minor Changes

- 9c5d997: A promote review asks for exactly what the promote refuses, and names each Durable Object class added or removed.
- c5cb46d: Deleting a team in the dashboard now deletes its tenant on the platform too, and is retried until it has. `POST /tenants/:tenantId/delete` is new; a deleted tenant's credentials can no longer publish, and it is not charged for later months.

### Patch Changes

- c5b7951: Logouts an issuer has waiting are drained until none are left, not a few at each scheduled pass.
- Updated dependencies [9c5d997]
  - @substrat-run/contracts@0.274.0
  - @substrat-run/kernel@0.282.0
  - @substrat-run/control-plane-client@0.22.0

## 0.281.0

### Minor Changes

- 026fd42: The backups of a deleted app are deleted 30 days after the delete, and the delete dialog says so. `ScopeBackupStore` gains `endAll`, which a custom store must implement.

### Patch Changes

- ce328f6: A view of a platform request shows only the fields its kind lists, so a mail's text is never shown to a reader.
- 1b1c0b2: Reaping a tenant, or an app past its retention, releases its hostnames and custom domains. They stayed `active` in the directory.
- Updated dependencies [1b1c0b2]
  - @substrat-run/kernel@0.281.0

## 0.280.0

### Minor Changes

- c6125f0: The platform can deliver an issuer's back-channel logout to an app of the same tenant (`deliver-logout`). No issuer asks for it yet.

### Patch Changes

- Updated dependencies [c6125f0]
  - @substrat-run/contracts@0.273.0
  - @substrat-run/kernel@0.280.0

## 0.279.0

### Patch Changes

- 36d51d9: A copy of a scope that keeps taking writes completes, also when a table has a unique index on an expression or when rows are rewritten faster than the copy catches up. The scope's own code reads the copy, so rebuild an app to get this. A copy that is still refused says why and what to do.
- Updated dependencies [3bf4efa]
  - @substrat-run/oidc-rp@0.19.0
  - @substrat-run/kernel@0.279.0

## 0.278.0

### Patch Changes

- Updated dependencies [c580b71]
- Updated dependencies [96a004a]
  - @substrat-run/contracts@0.272.0
  - @substrat-run/kernel@0.278.0
  - @substrat-run/oidc-rp@0.18.0

## 0.277.0

### Minor Changes

- ca03b79: The Workers for Platforms script fee is counted from the platform's own catalog, not from Cloudflare's list: each day's live archive, serving, environment and unfinished-copy scripts are attributed per tenant and app (`wfp_catalog_script_days`, `CloudflareUsageDay.catalogScripts`, `readCatalogScripts`), the staff platform-costs reading gains `scripts` (catalog and Cloudflare counts per day, the fee beyond the plan's 1,000), and the cost rollup runs without a Cloudflare token. Once a day the namespace's list (`listDispatchScripts`) is compared with the catalog, and a difference over 50 scripts or 5 % is filed as a `cost.script-drift` row the staff failure digest mails. Cloudflare's own list (`wfp_script_days`) is kept as the reconciliation and no longer priced.

  **Changes a billed allocation:** an environment's serving script (`<stem>_e<ulid>`) and a major's (`<stem>_m<N>`) that is not the app's current serving script are now attributed to the stem's app. Their Worker CPU and Durable Object requests move from `unknown` (no tenant, billed to nobody) to the app's owner. It applies to days the rollup reads once this is deployed; days already read are not recomputed.

### Patch Changes

- Updated dependencies [79e4d4a]
- Updated dependencies [ca03b79]
  - @substrat-run/kernel@0.277.0
  - @substrat-run/contracts@0.271.0

## 0.276.0

### Minor Changes

- 63567b2: The console's Meters page draws cost and billing per day above its tables: stacked bars by tenant, Cloudflare cost class or app, or cost against billed, over 7, 30 or 90 days. `GET /meters/platform-costs` carries the per-day cuts by class and app (`series`), optional on a plane from before it.
- 1c1f8b2: The install catalog marks a plugin (D-84): a push whose model declares `plugin: true` records `plugin` on the app's registry row, and the tenant plane's `listCatalog` carries it. Behind `PLUGIN_CATALOG_HOST_FILTER=on` on the dashboard, off by default, a team's New-app catalog lists a plugin only where an active install offers every contract it uses, as the install preflight plans it.

### Patch Changes

- Updated dependencies [63567b2]
- Updated dependencies [da1c432]
- Updated dependencies [1c1f8b2]
  - @substrat-run/contracts@0.270.0
  - @substrat-run/kernel@0.276.0

## 0.275.0

### Minor Changes

- 4e16fa6: A retention for version archive scripts, switched off: with `ARCHIVE_SCRIPT_RETENTION=delete` the control plane's scheduled pass deletes a bounded number of archive scripts per pass that nothing runs or names (`archiveScriptDeleteRefusal`): never one production, an earlier major, a live scope, an environment or an unfinished copy uses, none younger than 14 days, and none of the last five versions a channel was promoted to. `report` logs what it would delete. The version is kept and marked `bundlePrunedAt` (`HostAdmin.markVersionBundlePruned`, a directory column on both hosts, audited as `pruneVersionBundle`; the directory refuses a bind onto a marked version, and `HostAdmin.clearVersionBundlePruned` takes a mark back when a hold read after it still needs the script, audited as `unpruneVersionBundle`), and a promote, backout, serve, bind or preview of it is refused with a 409 that asks for a push. A push whose registration fails now deletes the script it uploaded unless a version records it.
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
- 49fc167: A push to a connected GitHub repository starts its build with a credential for that one commit (D-66). The control plane mints it at `POST /build-tokens` for the platform's own services only; it names the team, the app, the commit, the version and the build's id, lasts ten minutes, and reaches nothing but `POST /verticals/:slug/builds`. Used again it answers with the same build, and so does a redelivery after a lost answer: the caller names the build, and the builder accepts an id once. Building on push stays switched off.
- df42c04: A platform build has a page in the dashboard, and its check runs on GitHub link to it (#2957). It shows the steps, how long each took and how the build ended, and follows a build that is still running. What the build printed is shown to people who can manage the team's apps. The control plane answers it at `GET /tenants/:tenantId/builds/:buildId`.
- 0f2e02b: `GET /meters/cost-anomalies` (staff, `readCostAnomalies`): a Durable Object class's rows read and written per closed UTC day, and what each class, script and the whole day cost at list price, each against the day before and against a ceiling (`COST_ANOMALY_THRESHOLDS`: 3x the day before from a floor, or over a ceiling in rows or USD). The rollup gains a `dispatch_scripts` cost dimension, one platform row a day holding the dispatch namespace's script count (`CloudflareUsageDay.dispatchScripts`, read when the reader names `dispatchNamespace`), and the reading shows each day's share of Workers for Platforms' script fee beyond the 1 000 included scripts (`wfpScriptFeeOf`).

  The control plane's scheduled pass judges each newly read closed day (`cost.jump`): a class, script or the whole day at 3x the day before or over its USD ceiling is filed once as an ops-failure row, which the staff failure digest mails to `STAFF_ALERT_EMAIL`. The console's Meters page shows the jumps and the dispatch namespace's scripts and script fee per day.

- ebce816: The Cloudflare cost rollup attributes a tenant's own platform object (its directory, named `tenant:<id>`) to that tenant (`object`), and the objects that hold no scope in a script only one tenant's scopes run in (sweeper, delivery broker, config, identity) to that installation (`installation`), stored history included. Both show per tenant in the console's platform cost, split by how each cost was attributed, and neither is in any tenant's price, allowance or charge.
- def1831: The staff cost-rollup read pages instead of clipping: `GET /meters/cloudflare-costs` answers a `nextCursor` when the window holds more rows than one page, and takes it back as `cursor`, so a window is read whole even when a single day exceeds a page. `readAllCloudflareCosts` on the staff client walks the pages. `CostDayFilter.after`, `costDayKeyOf` and `costDayKeyAfter` are new in the kernel.
- 09d4bd8: A contract use that a `substrat.dependencies` entry names binds only to an install of that app, and a push that names a bound use under another app is refused. `appContractsOfManifestJson` returns the app each named use goes with, as `usedWith`.
- 3919acb: K-70: the admin log is pruned only row by row, each row's sealed archive read back from the lake, opened and matched against the directory's own row first; the census proves the admin log the same way.
- 36b724a: A tenant's meter can be read on its due-work object's first alarm of a UTC day (K-69), beside the pass's daily snapshot, and `GET /meters/days/compare` sums the two per day. Behind `METER_ON_WAKE`, on in TEST only.
- 14fcab4: An install whose use of a contract acts as the person may read for that person with the keys the contract's offer opens. `offerDelegations` and `personUsesOf` derive both halves, the generated entry hands the door every module's `offers`, and the version flow serves them to the dashboard, which grants the team auth-server's exchange only to such a bound install (D-89). Such a call writes only when one owner holds both apps (D-96). A push is refused when the offers naming one contract open more keys together than a delegation can carry.
- 55f7ff5: Platform costs split the dispatch namespace's scripts per app and tenant: `wfp_script_days` is a new cost dimension (measured and attributed, never billed), and the staff reading carries an `unbilled` block with each tenant's scripts at list price. The namespace's script list is now read by cursor, which also corrects `dispatchScripts` (the page-number list it was counted from answered the same first page again, so the count stopped at 100).
- 61d6764: K-68 step 3f (B3): the registry's tenant summary carries when a tenant entered `deleting`, and with `fleetListsFrom: 'registry'` (`DIRECTORY_FLEET_LISTS=registry` in the control plane, off by default) the staff team list `GET /tenants` reads that summary instead of the directory's copy, saying when its rows were true (`asOf`, `consistency: 'eventual'`).
- 3a5d040: The team owner can move an app that Substrat builds from a hosted repository to its connected GitHub repository (#2953, D-66), from the card the repository is set up with. Code that is only in the hosted repository is not copied, studio chats keep their conversations, and a chat with unmerged work stops the move until it is merged or removed. `PUT /tenants/:tenantId/verticals/:slug/repository` takes `replaces`, the id of the hosted project to move, and answers `repointed`.
- 3a60c61: K-70: the copy-ledger backfill is retired. `POST /scope-copies/backfill` and `backfillScopeScriptCopies` (with `BIRTH_WINDOW_MS` and `CopyBackfillPage`) are removed: it was a one-time walk, and the last decision that read the admin log as its own record. `ADMIN_LOG_RECORD_READERS` is now empty, so the admin log's window prunes when every switch says so. An environment where the backfill has not walked the whole log runs it from an earlier release before its window is set.
- 8e67635: Staff can read a scope's whole copy ledger with `GET /tenants/:tenantId/scopes/:scopeId/copies`: every script it names as holding a copy of the scope, with each entry's state and role. Read-only and staff-only, so the scripts a scope may still hold data in can be checked before any of them is deleted.
- 1ae03c8: A tenant's alarm can prune its own storage samples past retention after its meter reading of the day, and only once the directory lake holds a copy (`pruneTenantScopeStorage`, three new lake data sets for the samples). Behind `STORAGE_PRUNE_ON_WAKE`, on in TEST only.
- 8cac15a: The wire envelope has one version, `substrat-wire/2` (K-66, W9). The router and the control plane sign it whenever they sign, and the platform entry refuses a version 1 envelope as `malformed`. `WIRE_SIGN_VERSION` (both signers), `MCP_LINE_CALLER` (the router) and `WIRE_ENVELOPE_MIN` (the control plane) are no longer read; the MCP line's delivery always names its caller. An app whose entry predates version 2 is held at `dual` until it is pushed again. Removed from contracts' `wire-signing`: `WIRE_ENVELOPE_VERSIONS`, `WireEnvelopeVersion`, `WIRE_SIGNED_VERSION_DEFAULT`, `wireEnvelopeTag`, `wireEnvelopeMinOf`, `WIRE_ENVELOPE_MIN_VAR`, `v` on the claims and the signer's input, an expectation's `minVersion` and the refusal reason `version`; from control-plane-api: `platformWireVersionOf` and the signer's `version` setting. `version2-preflight` also holds on any envelope refused in the cutover window outside client noise, and on counts it cannot judge (absent, unread, sampled or cut short).

### Patch Changes

- ac2a81c: Only staff may deliver an auth server's partition switch (`substrat:partitions`): it is refused from any other credential at `/configure`, in an install's config and in a managed tenant's config.
- bb4d9bb: A vertical's worker starts with less on the heap (Cloudflare refuses a Worker whose startup costs too much, validation 10021). The host's API reference no longer ships its 4.75 MB renderer as source text in every worker: it is packed (gzip, base64) in a module loaded on the first request for the page, and the page serves the same script. Contracts declares `sideEffects: false` and marks its top-level schema initializers `/* @__PURE__ */` after `tsc`, so a bundler drops the schemas and modules a worker reads nothing of.
- 69fd2d9: A write in another app is queued (D-90). contract-tests exports its process module (`processMod`, `PROCESS_MODULE_ID`, `PROCESS_START_KEY`, `PROCESS_WRITE_KEY`, `QUEUED_PROCESS_PEER`) for a suite outside the package. control-plane-api's tests hold a queued write end to end on the pure host: a receipt when the caller commits, done or refused afterwards with the outcome event in the calling scope, and a revoked grant refusing the next call and stopping a started process before its next step. The builder studio tells a plugin to queue a change in its app from module code and to call the app directly only to read.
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

- 0f90784: The control plane can answer a question from staff about the fleet (`POST /assistant/ask`, `GET /assistant/status`): a model the host injects reads a closed list of reads, field by field, as the person asking. Off unless the host offers one. Each question leaves an `assistantAsk` access-log row, without its words, before the model is asked. In `assistant-turn`, a refused or failed read no longer counts as a source. The label of a read shows `20+` for a page that more may follow.
- 3426f20: `substrat scope status` and the console's scope page say how many of the running version's migrations a scope has recorded, and which are missing, or why that is unknown. The platform sweep no longer reports migration figures from a control plane that runs no modules, where every scope read as migrated.
- 543d2f2: The address of a customer's own server is checked, counted and logged when a person saves it, and refused from the app's own server. A connector call carries it only where `CONNECTION_TYPED_HOSTS` is on.

### Patch Changes

- fd2bd5f: An app's worker can read an address a person supplies with `publicReadLine`: https on every redirect, without credentials, capped and budgeted, with its `Content-Length` kept. The platform can enable public reads for named apps. A read that fails or is abandoned gives its budget back, and no error repeats the address.
- 14310fa: The console's ⌘K palette can ask the assistant: the last row asks what was typed, and the answer is drawn in the same box with what was read and links to the console's own pages. Shown only where the control plane offers one.
- 51beb9f: A connector call that fails because the platform refused its request says so, instead of reporting the provider's 403, and a failed check of a typed credential no longer blames the provider.
- d2f45f6: Migration state that nothing records is no longer reported as success. `GET /fleet/migrations` answers `501` on a control plane that runs no app modules, so `StaffClient.migrationProgress()` now throws a `501` against the hosted control plane. `substrat scope status` says a hosted app's schema is unknown, and the console drops its Migrations tab and the `Schema 0` row.
- 5234ee7: The control plane computes a version's permission digest from the registry it carries, and stores that one.
- b7bc80f: A promote whose upload Cloudflare refuses because the app takes too long to start (error 10021) is tried again up to two times, after 2 and 5 seconds; only the upload is repeated, and each refusal stays in the failure record. The app's owner is told that the app starts too slowly and how to make it start faster.
- 1cd2aa7: A push warns when the app's code holds more than 60 MB of JavaScript heap once it is loaded, since Cloudflare may then refuse it for taking too long to start (error 10021). The platform measures it during the build, after garbage collection, so memory let go of while loading and `ArrayBuffer` bytes are not counted. The version is published all the same.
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
  - @substrat-run/control-plane-client@0.21.0

## 0.272.0

### Minor Changes

- e2b13c0: The wire readiness report says which script and version wrote each verification fault, which kind it was, whether the call was still served or answered 503, and when. It can also be asked for on its own, over a window of up to a day.

### Patch Changes

- 9d2744b: A call to a version uploaded seconds ago is asked again until its scope object can be reached, so creating a preview straight after an upload no longer fails with `this request could not be verified`. The wait ends a minute after the version was made, and the writing operation still runs once. The entry's `wire` line names what its nonce store threw (`cause`, with Cloudflare's `remote`, `retryable` and `overloaded` flags), never its message.
- 30a9eb0: An app that keeps no nonces, such as an auth server, is no longer read as keeping them and stays in dual. The up-call path table moves to `@substrat-run/contracts/wire-up-calls`, so a bundle built on this release reads as making only the up-calls it can make, not every one.
- 8910b8a: The wire walk and the readiness report keep a window's wire counts for five minutes per isolate (`wireCountsCache`), so a flip's passes do not each read the whole window from the log store; a failed read is not kept.
- 90c9910: The wire readiness report's faults are dated by the step it names: each time is the start of its 15-minute or one-hour bucket.
- Updated dependencies [9d2744b]
- Updated dependencies [5e96143]
- Updated dependencies [30a9eb0]
- Updated dependencies [345574d]
- Updated dependencies [345574d]
  - @substrat-run/contracts@0.266.0
  - @substrat-run/oidc-rp@0.17.0
  - @substrat-run/kernel@0.272.0

## 0.271.0

### Minor Changes

- ab1d8f4: K-70: the directory records where the admin log's whole archive began, its own backfill walks the admin rows before that sealed per owner (`backfill` with `archive: true`, the `backfillAdminArchive` admin action), and the admin log's prune is refused (`not-archived`) until that walk has ended.
- 25c9817: K-70: the admin log can be pruned to a window of its own, with no default: the sweep takes per-data-set windows and never prunes the admin log on the general one, the prune gate allows it only once named, archived whole, given a window and read `on`, and history reads and the census cut at that window. The sweep's prune also runs on a pass whose outbox is empty.
- 3792ee8: A delegation may name a contract the app offers instead of an app (`{ contract, permissions, channels: ['peer'] }`, D-89): whichever install a tenant binds to the app for that contract may act for a person there with those keys, and no other. The door hands the keys on as `bound`, and both scope hosts count them only once they find the calling install bound for the contract (`delegationThroughBindings`); the dashboard delivers the grant to each bound install (`GET /tenants/:t/scopes/:s/contract-bindings-to`), and `PERMISSIONS.md` names the row by its contract.
- 562b4d0: An install that alone offers what another install uses optionally (D-89) is bound for that use: the install preflight and the install review list each such use with how it calls (as the person, with personal data), the dashboard's install form shows them, and the install made on the form writes each as the using install's peer binding, audited and removable on its peers panel. A use another install fits too is left for the peers panel. A use the form showed and the install could not bind fails the install's contracts step, naming each host and contract.
- 56ed8fe: A contract use may be declared `optional` (D-89): the app runs without an install offering it, so an install is never refused for one. It binds where one is chosen, or where exactly one live install fits and binding it contradicts neither the install another use binds to of the same app, nor a row the app already holds, nor the install its people come from; otherwise it is left unbound. A plugin's use is never optional. The bump classifier ranks an added optional use, or a use made optional, as minor, and a use made required as major. The install preflight marks an optional use in the choices it answers, so an install form owes no choice for one.
- 98c6d9f: An outside connector release declares the options a binding of it takes, in its manifest (`bindingOptions`: flat string, integer, number or boolean fields, #2614). The control plane checks a binding's options against that declaration before the release is called, and refuses (422) an option it does not declare or one outside its declaration; the release's own `bind` is still asked as a second check. The provider's catalog entry carries the declaration, so a connect or bind form can be drawn from it, and a move to a release that drops, changes or newly requires an option is refused. A release that declares no binding options takes none.
- 9dd7fe1: K-70: an outside connector release keeps its own record (`outside_connector_releases`): its newest upload and its newest approval or revoke, caught up from each admin row in the unit that writes it, on every start and after a restore. A live approval, a provider's current release, the catalog's providers and a repeat upload are read from it (`HostAdmin.outsideConnectorReleases`), so none lapses with the admin log's window.
- 1c80600: K-70: the reconcile parity reading judges each pass receipt's kind from the row before it kept in a record of its own (`pass_receipt_priors`, `HostAdmin.passReceiptPrior`), taken when the receipt is written from each scope's newest receipt or kill-switch row (`scope_reconcile_marks`), caught up in the unit that writes each row, on every start and after a restore, and kept as long as the admin log keeps the receipt. A receipt whose previous row the admin log's window has pruned is judged as before, not read as the install's first.
- edca19a: Push sends each module's offers, and both control-plane push routes refuse a registry whose offers differ from what the modules declare.
- db4701d: Filter and sort the console's scopes, run explicit backups with progress, and inspect backup history and retention. The staff client supports polling a backup in progress and reading the platform's retention settings.
- 5d4144b: K-70: a store driver's first-rollout gate reads its own records — the newest finished-deploy attestation per driver and registration digest (`store_driver_attestations`, `HostAdmin.storeDriverAttestation`) and the row each rollout ended good on (`store_driver_good_rollouts`, `HostAdmin.storeDriverGoodRollout`) — caught up from each admin row in the unit that writes it, on every start and after a restore. The gate's verdict no longer depends on how much of the admin log is kept, and it reads no bounded scan of it.
- c00fc0c: K-70: a scope's studio admission keeps its own record (`scope_studio_admissions`), caught up from each admission row in the unit that writes it, on every start and after a restore, and gone when the scope is reaped or its row deleted. A reap reads it (`HostAdmin.studioAdmission`) to know whether the scope's studio workspace goes with it, so a scope admitted before the admin log's window is reaped with its workspace.
- 931b667: Support grants over HTTP (D-92 Q3): a tenant gives, lists and revokes them at `/tenants/:tenantId/support-grants`, and an app's developer reads a trace under one at `GET /observability/support-trace`, narrowed to the app's own hops and recorded in the tenant's admin log.
- 6b3df3e: K-70: the down channel a fleet walk admitted has a record of its own (`_substrat_wire_down_channel`), written with the walk's admin row and caught up from the newest applied one on every start and restore, so the wire's signed-only admission no longer reads the admin log and survives its window. `HostAdmin.wireDownChannel` reads it.
- aae44b9: K-70: the wire readiness report judges the last confirming fleet walk from the walk's own record (`wire_walk_passes`, `HostAdmin.wireWalkPasses`), which keeps every pass that is not a dry run since the newest one the judgement stops at, caught up in the unit that writes each walk row, on every start and after a restore. A confirmed walk stays confirmed however much of the admin log is kept, and a dry run no longer takes room the walk's passes need.

### Patch Changes

- d5d73ac: An entitlement grant or revoke now reaches a tenant's existing installs: a revoked key was honoured until something else reconciled them (#4795).

  `provisionReconcileTarget` and `reconcileProgressOf` take the tenant's list, and `HostAdmin` gains `fleetEntitlements`.

- fc97662: Bind first-administrator setup to the installing account and validate initial credentials at delivery.
- 02a5771: A queued call's mark rides the target the platform's call envelope signs, so a signed-only entry hands it on as proven and a mark sent as a header alone grants nothing (#4732).
- 1dc4f66: The version script re-upload gives a script values of its own again where the shared-credential withdrawal names its app, as the app's push does, instead of leaving every such script alone.
- 057af4c: A store attached to a script no longer leaves the script's doors naming no app: when writing its settings back would drop a door's props, nothing is written, and the store reaches the script by uploading it again from its stored modules.
- fce5762: K-70: a scope's system and peer switch status read explains a module or peer that is off (who switched it off, why, when) from the switch's own record (`switchedOffByOf`), never from the admin log, so the explanation stays however much of the log is kept.
- d945ccc: Staff can upload a version's own script again, in place, as its push did (`POST /verticals/:slug/version-scripts/reupload`, a dry run unless `apply: true`): the same version, the shared values, nothing minted. It repairs a live version script whose service bindings a settings write left without their props. The re-wrap now reads the broker relay's targets the way a push does.
- 42b4be5: The down-channel flip holds a script whose entry verifies version 1 only at `dual`, by name, since it would refuse every call the signers send on version 2; readiness names it among the `signed-only` blockers too.
- a3d9941: The wire walk writes nothing back to a script whose settings read shows a service binding without the props its upload gave it (`props-unread`), so a walk can no longer strip the app from the drain door's binding and leave the script's drain asks refused.
- 243c029: The wire walk reads a script's settings again after 1, 2 and 4 s when the read right after its write still shows the old values, so a write that landed is no longer held as a verify failure.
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

## 0.270.0

### Minor Changes

- fd59c8d: An upload carries a supervised delivery broker's facet, behind the switch that ships a scope's facet: `substrat push` packages it once the control plane lists `broker-facet`, the push route binds it beside a supervised scope's facet, the platform's broker forwards to the supervisor the generated entry registers, and the broker's relay goes through its supervisor's handle, pinned to its tenant.
- c29549e: The delivery broker's shadow recorder is deleted, with its comparison: `ShadowRecorder`, `compareDeliveries`, `witnessQueries`, `comparisonSince`, the `shadow` delivery mode, `/internal/delivery-comparison` (`DELIVERY_COMPARISON_PATH`) and the control plane's `/delivery-broker/comparison` are gone. A scope hands an event to its broker only where its mode owes it the lake or the relay, so a live scope owing neither hands off its intents alone. A control plane from before that still says shadow is read as off. The recorder's tables stay, unread, and their rows are pruned.
- dc88b71: Breaking: a connect link asked for by writing and the credential form are always on. `ConnectLinkSendDeps`, `ConnectCredentialDeps` and `connectCredentialDrainHandler` no longer take `enabled`, and `CONNECT_LINK_SEND_OFF` and `CONNECT_CREDENTIAL_OFF` are removed.
- 7250c66: A connection keeps the outside connector release it runs, by digest (`Connection.releaseDigest`), and staff move it between approved releases. A normal revoke is refused while a connection holds the release (#2614).
- dd39c5c: A push whose version imports another app's event by naming that app (`consumes[].from`) is answered with a warning naming each import and the contract use that replaces it (`events.uses`, D-89). The push still publishes; the old spelling keeps working until a release announced at least 90 days ahead refuses it.
- f3c7c0c: An outside connector's connection is bound and swept through the release it runs: the release normalises a binding's options, and a sweep's answer is landed by the platform in the bound scope through the binding's operation only.
- c1051f3: An outside connector's current approved release is its catalog entry: the connect door holds a new connection to its declared fields, grants and release, and Test connection asks that release as the connection (#2614).
- fc055b6: An outside connector release is held around every call: a start lease written before the approval is read, a revoke that waits for earlier starts, a script entry that refuses a lapsed lease, and a delivery that keeps the release its first attempt ran until it settles.
- ae542e2: An approved outside connector release can run as a script of its own per digest, behind a relay that admits only its declared hosts and injects its credential (#2614). Off unless the control plane names a namespace for them.
- 72945ae: D-90: a synchronous call one app makes into another as itself is written with the calling app (`peerCaller`) and whether the target declares the operation a query (`peerQuery`), and a staff read, `GET /observability/peer-calls`, names the deployed apps whose calls the query-only switch would refuse. A call placed from a queue, by the control plane or by the router for a named environment, is marked for the target's line (`PEER_CALL_PLACED_HEADER`, handed on beside a signed call's envelope) and counted apart.
- be75456: A peer call a module queues to its people master is refused, as the router refuses one it places, when the control plane is switched to enforce the people binding (`peopleMasterBinding: 'enforce'` on `peerInvokeHandler`, `PEOPLE_MASTER_BINDING=enforce`): until the tenant binds the master as one, the drain settles the call refused rather than placing it. Off by default.
- 7f597c6: Process v1 holds on every host (K-77): a write a process's hold admitted fails the process at its next step, and a process that holds nothing has a deadline. The resume switch that held both back is removed: `PROCESS_RESUME_BINDING` and `PROCESS_RESUME_ON` are no longer exported, `SqliteScopeHostOptions.processResume` and the uploader's `processResume` option are gone, and a scope no longer reads `SUBSTRAT_PROCESS_RESUME`.
- d561e17: A release whose scopes are supervised may carry its routes as a routes facet: behind the control plane's own `routesFacets` switch, off by default, the uploader puts the platform's routes module in front of the app's entry, which hands each routed request to the routes facet with the tenant pinned before any of the app's code runs (`platformRoutesFacetDecision`, `registerRoutesDoor`, `routesFacetHooksFrom`, contracts' `./routes-dispatch`). The door's own paths (`ROUTES_DOOR_PATHS`) never reach the routes, and a request handed on keeps the platform's records of it.
- 5b6b6a7: Track B: the platform can register, read, withdraw and roll back a move of one existing scope into a facet on a deployed app, behind `SCOPE_FACET_MOVE_APPS` (unset everywhere); each staff move is written to the admin log.
- 15c8e10: Staff move scopes into a facet in waves (`POST /facet-moves`: register, withdraw or roll back one app's primary scopes in the tenants named, each audited) and read the progress a page at a time (`GET /facet-moves/progress`).
- 186bf65: A supervised scope can hold the control plane's export, restore, rewind, redaction and delete to its own check of the control plane's version 2 signature, arguments included, behind `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM`, off by default (#3466). The platform entry now hands the control plane's verified call envelope and signature on to the app's door. A held restore's dump travels once, in the signed body.

### Patch Changes

- 805cfb9: A production install is live for its delivery broker while its running version hands everything to the broker, and the issuer whose mail the broker carries while that mail is routed to it: `DELIVERY_BROKER_SHADOW`, `DELIVERY_BROKER_LIVE` and `DELIVERY_BROKER_LIVE_TENANTS` are no longer read.
- c72ebd3: An app's routes facet reaches the network only through the platform's egress gate, behind the scope facet's switch (off everywhere), through an exit (`SubstratRoutesEgress`) that writes the asserted tenant as the claim over whatever the routes wrote.
- 7c65f7d: The wire walk writes nothing to a script that holds one of its settings as a secret binding, and says so (`secret-held`), since writing it as plain text would replace the secret. A verify failure's message now gives each differing name's binding types, expected and read, so a changed type reads apart from another value.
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

## 0.269.0

### Minor Changes

- 39fbd5d: `substrat install <slug>` installs an app the workspace owns at its prod version, and `substrat update <slug|scopeId>` moves an install to the current prod version, with no visit to the dashboard. Both require the signed-in person to have permission to manage apps in the selected workspace. A resumed binding reports an unknown owner-seat reservation. An install that needs a choice the workspace leaves open is refused, naming the flag that makes it; an update that would break another install's imports is refused with the listing, unless `--ack-export-break`. Running `substrat install` again finishes an install an earlier attempt left part way. Installs made this way appear in the dashboard's Apps list once they finish. The kernel exports the home-scope rule over scope rows already read (`homeScopeAmong`, `isHomeScopeCandidate`).
- 9cff2d3: A dependent's binding to its people master records that it is the master's (`peer_bindings.people`, K-63): the install's people step and a person's pick of the master on the peers panel write it, a moved binding keeps it, and `PeerBinding.people` reads it. A control plane switched to `PEOPLE_MASTER_BINDING=enforce` refuses an install's peer call to its people master without such a binding, in the directory and in the routing read model alike; off by default. Staff can record the bindings made before with `POST /people-bindings/backfill`, a dry run unless `PEOPLE_BINDING_BACKFILL=on` lets it write.
- e36b63b: A queued call from another app may start a process in its target (K-81, proposed, amending K-77; D-90 step 3). The process runs each step as the calling app, with its start key checked again before every step, so a revoked grant stops it at the next one. A synchronous call, or a call asking who a person is, is refused. The door answers the run beside the result, and `POST /internal/vertical-run-status` reads it for that app alone. The control plane's drain keeps a call that started a process pending, follows the run each pass and settles the intent when the run ends.

### Patch Changes

- aaad075: Keep container passes running while their box is idle and preserve the full pass deadline when startup completes during timeout setup.
- 477bc89: A use of a contract says whom it acts as and whether a person's data reaches the app (`as: 'person'`, `personalData: true`), and PERMISSIONS.md shows every use that way (D-89).
- Updated dependencies [39fbd5d]
- Updated dependencies [99d1d55]
- Updated dependencies [06c68d8]
- Updated dependencies [50f486a]
- Updated dependencies [175d316]
- Updated dependencies [9cff2d3]
- Updated dependencies [c978bdd]
- Updated dependencies [e36b63b]
- Updated dependencies [477bc89]
  - @substrat-run/control-plane-client@0.20.0
  - @substrat-run/contracts@0.263.0
  - @substrat-run/kernel@0.269.0

## 0.268.0

### Minor Changes

- 7004cec: Read the latest and served versions of a team's apps together in bounded, audited deployment pages.
- 59d7da9: Report each deployment's hosted, connected or missing project repository with a single metadata read per workspace page.

### Patch Changes

- Updated dependencies [7004cec]
- Updated dependencies [982b7b0]
- Updated dependencies [59d7da9]
- Updated dependencies [e093f4c]
  - @substrat-run/kernel@0.268.0
  - @substrat-run/contracts@0.262.0

## 0.267.0

### Minor Changes

- fca8335: Allow staff to register regional credentials once in the console and store them encrypted in the control plane.

### Patch Changes

- Updated dependencies [fca8335]
  - @substrat-run/contracts@0.261.0
  - @substrat-run/kernel@0.267.0

## 0.266.0

### Minor Changes

- c721713: List the newest and channel versions per app with a total and the latest Git repository. Use `substrat dashboard deployments --versions all` for full history or pass a recent version count.
- 864118e: Add fleet region registration and app placement contracts and staff client methods.
- 8631549: Expose the existing Signature V4 signer for bucket requests and add a staff client method for publishing signed regional builds.
- 8597299: Add authenticated region health probes and a staff client method for checking regional router and directory readiness.
- ba7cf2d: Support authenticated region-local delivery of instance configuration through the existing configure route.

### Patch Changes

- Updated dependencies [c721713]
- Updated dependencies [edaa457]
- Updated dependencies [864118e]
- Updated dependencies [8597299]
- Updated dependencies [ba7cf2d]
  - @substrat-run/kernel@0.266.0
  - @substrat-run/contracts@0.260.0

## 0.265.0

### Patch Changes

- cd1a6f4: `HostAdmin.endImpersonation` takes the session's tenant (K-68): named, the hosted directory reads the session where that tenant's records are kept, and a session of another tenant is unknown. The dev connector paths name their connection's tenant on a bind, a sweep and a dispatch's recorded calls.
- 2969d4f: The events lake always carries each event's trace id, and a trace read always looks for a trace's events there: the setting that turned it on while the lake's stream was recreated is gone.
- Updated dependencies [cd1a6f4]
- Updated dependencies [a60d8bf]
- Updated dependencies [6ef7c6c]
- Updated dependencies [2969d4f]
- Updated dependencies [e43f657]
  - @substrat-run/kernel@0.265.0
  - @substrat-run/contracts@0.259.0

## 0.264.0

### Minor Changes

- 06cd0d2: The staff client gives a person one of a team's roles and takes it back (`assignRole`, `unassignRole`), over the audited role-assignment routes.
- 23d3fd9: A push answers with a warning when its bundle is older than what the control plane's settings ask of it: its scope drains still ask with the shared credential while the platform gives the drain binding (an `@substrat-run/adapter-cloudflare` before 0.260), or it keeps no nonces where the signed wire is live (before 0.163). The push still succeeds; the CLI prints each warning.
- 3b24792: Every delivery of `substrat:auth` records the sign-in it delivered: there is no setting for it any more. `createControlPlaneApi`, `ManagedTenantDeps` and `StudioInstallDeps` lose the optional `recordSignIns`; a host that implements no `recordScopeSignIn` records nothing, as before (K-67, #3567).

### Patch Changes

- 1d8617a: `substrat serve` fulfils `provision-child`: the child scope is provisioned under the dev node, kept across restarts and drained; the rules it shares with the control plane's drain move to `@substrat-run/contracts`.

  A child's id is reserved for its parent and slug before the entry is asked, the child types the home type declares are judged before anything is written (`childTypeRefusal`, shared with the kernel), and a child is recorded before its request settles `done`.

- 381f576: A clean-room preview's hostname is minted under `platformHostnameDomain` when the control plane names one, as provisioning's is.
- fd6e7a2: The up-calls a wire record lists no longer read the container passes module. A pass runs in a container that reaches only its door, and one importing the contracts root listed every up-call family, the drain prompt included, so the push warned about an old adapter that was not there.
- Updated dependencies [a5f5d90]
- Updated dependencies [96b2ad3]
- Updated dependencies [1d8617a]
  - @substrat-run/kernel@0.264.0
  - @substrat-run/contracts@0.258.0

## 0.263.0

### Minor Changes

- e9227d4: The staff client reads the platform's mail over the last 24 hours against its daily quota (`readMailQuota`), and the console's Observability page shows it as a "Platform mail" card.
- 60d1432: An upload can bind the platform's egress gate, with the app, the version and that version's declared outbound hosts as the binding's props.
- 1b7ac14: Each tenant's app can have a daily share of the platform's mail quota (`PLATFORM_MAIL_APP_SHARE`), so one app's batch waits for tomorrow instead of using the day up for every other app (#4374). Over its share, an app's mail waits as for a spent quota. The senders behind `send-email` and `connect-link-send` are told whose tenant the mail is for. Off until the setting names a share.
- 6114b0b: The control plane's `VERTICAL_READ_SIGNALS` (`all`, or exact app IDs) makes the uploader bind `SUBSTRAT_READ_SIGNALS=on` on the named apps' scripts, so their scopes open the signal socket. Unset binds nothing (#4361 row 6). The kernel exports the binding's name and value.
- 817a1f5: The staff re-wrap also reaches every version's own script a live scope runs on: it uploads the version again onto that script, in place and with no migration, with values of its own in place of the shared ones.
- 49ab03a: D-94: archiving a plugin built for a scope turns its sign-in client off at the tenant's auth-servers, and restoring it turns it on again. `PATCH /internal/managed-client` pauses and resumes a client the platform registered: paused, it signs nobody in, its tokens are gone and no account page lists the app. The archive happens first; when an auth-server cannot be told the route answers 502, and the same request repeated finishes it.
- e4bda66: `WIRE_CREDENTIAL_WITHDRAW` reaches every upload of an app it names, not only its serving script: a version's own script at its push and an environment's script at its serve hold values of their own too.

### Patch Changes

- 87aaf44: A keyed connector's write-back dispatch reads its binding naming the asking scope's tenant, and answers another tenant's connection with the same final refusal as an unbound one.
- 3e69f72: A scope whose whole batch of events the lake refused now ships the events behind them, and an event too large for one request is refused and counted instead of stopping its scope. The refused events stay in the outbox, unstamped. `readUndrainedEvents` takes an optional `offset` and says where it started.
- 31df219: `appDependenciesOf` is the one reader of what an app depends on (D-89): the apps it calls, where it takes its people from, the events it consumes, who may act for a person in it and the capabilities it needs, read the same whether the app wrote `dependencies` or the declarations it replaces. `callsOfManifestJson` and `peopleOfManifestJson` read through it.
- fe62bde: Where `SUBSTRAT_CADENCE_DUE=alarm` puts a scope's due work on its own alarm, the sweeper's pass now leaves the scope's executor retries to that alarm too, and drains first attempts only. The alarm is armed for each retry as it is written, and runs it through the vertical's own host. `drainDue` takes `{ alarmRunsRetries }` for that; a host or sweeper older than it drains every retry, as before.
- f370abb: Where `SUBSTRAT_CADENCE_DUE=alarm` puts a scope's due work on its own alarm, the sweeper's pass now leaves the scope's freshness checks to that alarm too. The alarm records a verdict when a window lapses or the heartbeat is due, and a commit wakes it when a type it last judged stale may be fresh again. `checkFreshness` takes `{ alarmRunsFreshness }` for that; a host or sweeper older than it judges every pass, as before.
- 5e57633: A scope arms its own due alarm when it is provisioned or reconciled, rather than at its sweeper's first pass, where the bundle registers the vertical's own host and the sweeper says it leaves that work to scopes (`leavesDueWorkToScopes`). The platform's supplied sweeper carries the new answer.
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

- 244f40a: D-94: a person an app lets build for a scope confirms the install of a plugin built for it (`studioInstallFor`, `ControlPlaneClient.studioInstall`). The app is asked again on every call. The confirmation names the digests of the version's install review and of the promote review over the version it replaces, and the entitlement keys the plugin needs that the tenant does not hold, and anything else answers the review again. It adds the plugin's own name and none of those: an install that needs one the tenant lacks is refused until the workspace's owner adds it. The own name counts as one of them when an engine, or another app the tenant can install or runs, goes by it (`ownNameEntitlement`). A plugin the tenant suspended or archived is refused until the tenant turns it on or installs it again. Each step is a request to the control plane's own route as the tenant holding the scope, and each install is written to that tenant's admin log first (`confirmStudioInstall`).
- 244f40a: D-94: a plugin a store owner installs from the studio gets a default hostname and a sign-in at the auth-server its store signs in at. `POST /internal/managed-client` takes an optional `place`, which lists the app beside its tenant's other places in the same transaction as its client, and a later delivery of the tenant's set leaves it listed. `studioInstall` answers `hostname` and `signsIn`. The reap of a plugin built for a scope removes its client and place at the tenant's own auth-servers too.
- 028d439: D-94: a person an app lets build for one scope gets a studio workspace of that scope's own. An allowed answer to `studioBuilder` carries `place`: the tenant holding the scope, the app serving it, and the contracts it offers, which are all a plugin built there may use.

### Patch Changes

- 99199b7: In `dual`, a platform call whose envelope verified and that only lacks a nonce store reaches the app as a proven call, with the app's own credential value, instead of as it came. An app holding values of its own and no registered scope host is no longer refused its provision, configure and lifecycle calls.
- 7fbd5f8: The kept-copy routes answer a script the dispatch namespace no longer holds with a 404 problem instead of an unhandled 502.
- 7aee94d: A promote made right after its push no longer fails with "WfP content read failed (404)": the read of the version's stored bundle is tried again for up to 90 seconds while Cloudflare settles the script the push just wrote.
- e9d0590: An app is given credential values of its own only when the envelope alone can prove every call into it: its scope host keeps nonces and its entry binds streamed uploads. An app without them keeps the shared values, and the re-wrap leaves it for a push.
- Updated dependencies [aeb700e]
- Updated dependencies [dc3b321]
- Updated dependencies [8be7d9e]
- Updated dependencies [244f40a]
- Updated dependencies [244f40a]
- Updated dependencies [028d439]
  - @substrat-run/kernel@0.262.0
  - @substrat-run/contracts@0.256.0
  - @substrat-run/control-plane-client@0.19.0

## 0.261.0

### Minor Changes

- 59da625: A schedule with a fixed cadence can run from its scope's own alarm instead of the scope sweeper's pass. Off by default.
- 75c84cd: D-84 as D-94 amends it: a peer binding made for a contract may name a child scope of the target app, while the child's parent is a live install, and a peer call then reaches that child. A call by name and a binding made for no contract never do. `contractBindingPlan` offers a child scope as a host to a plugin alone, and archiving a parent is refused while an install is bound to one of its children. A plugin that takes its people from an app is refused a child scope of that app as its host, since the app answers for its people in its home scope only. The dashboard's install form offers the home scope alone, so adding a child scope changes no install.
- 38662bd: A promote that changes the database of a private app copies every install before the new code is served, and is refused with nothing changed when a copy fails. `substrat promote … --without-copy` (`acknowledge.withoutCopy`) releases it without one, and is recorded. The copy is a backup the platform deletes after 30 days; `promoteVersion` takes `judgeOnly` (K-79).
- b2e6275: `devConnectorPlatform` takes `platform`: a local run connects, binds, sweeps and dispatches the platform's own connectors (Planima, WooCommerce, Scrive) through the control plane's drivers, answered by a mock or a recording and never by the provider.
- 22a9c68: A contract may offer an entity other apps keep copies of: the list a copy starts from and the events that carry it on. An install whose use does not say that it handles a merge and an erasure is refused (K-75).
- b2e6275: A named environment holds a scrubbed recording of a connector's calls, one per provider (D-93): `substrat environment connector-recording <name> <provider> <file>`, `HostAdmin.setEnvironmentConnectorRecording`, `PUT`/`DELETE /verticals/:slug/environments/:name/connector-recordings/:provider`. Production holds none. What answers from one is a separate choice.
- b2e6275: A named environment's connector calls can be answered from its recordings instead of the provider (D-93): `substrat environment effects <name> recorded-connections`. Nothing is sent, and a request with no recorded answer is refused. Off until the control plane switches it on.
- bd96d2b: A script moves to `signed-only` on its own counts: one app's refusals or faults hold that app, not the fleet. The counts are read by the hour, so a day or a week is exact, and the version must have run for the whole window, which no schedule of the app may be slower than.
- 91068a5: A queued call to another app reports back: when it ends, the platform writes `peer-call.done` or `peer-call.refused` into the scope that asked, so a consumer can act on it without polling (D-90).
- 7176ba5: The platform's own workers can call each other over a binding that names the caller, with no shared credential. `SocialRelayOptions` takes a `door`, and `platformSecret` is optional.
- 29a4cf1: The dashboard shows an installed plugin under the app it is bound to, in the app list and on both apps' pages. The control plane answers a tenant's plugins with their hosts (`GET /tenants/:tenantId/plugin-hosts`).
- 47e9645: An install that no version ask reaches (no receipt yet, or one that left something open) can be reconciled from its tenant's alarm instead of the scheduled pass. Off by default.
- 95b850d: D-94: an app built for one scope (`builtForScope`) binds to that scope only. `contractBindingPlan` takes the app's `builtForScope` as a required third argument and refuses another host with `built_for_another_scope`, and every peer-binding write refuses to make, move or clear such an app's binding to any other scope.
- 2eedf53: D-94: reaping a scope deletes the studio workspace kept for the people its app let build there: the source and its repositories, the sandboxes and the chats. It is the last step before the directory ends the scope, after the scope can no longer be restored. While a turn or a build runs in the workspace, or the studio cannot be reached, the reap is refused before it backs up or wipes anything. A scope nobody was ever let in to build for has no workspace, and is reaped without asking the studio. A reap asked again with a backup after an earlier try was cut short still takes no second one, and its refusal now names the backup the earlier try stored. The dashboard's Delete and Retire then finish with that backup instead of failing.
- bd96d2b: The wire-key walk and readiness report cover live scripts only, and now include named environments and earlier majors.

### Patch Changes

- 1bf98cb: Every signed call the control plane makes to a deployment names the tenant and scope it is for, so each one that changes state can be verified on its signature alone.
- 139c10c: A platform call waits up to five seconds for a scope's replay store instead of one, so a scope busy with its own work no longer fails the call.
- 7b4f0dc: The copy taken before a promote that changes the database refuses an empty backup again with its 409.
- dedb9ef: Storing a connection of its own on a named environment now reaches the environment's scope. An app that keeps an owner record has none for an environment, so the delivery was refused and the scope kept sealing to production's key. An install without an owner record is refused as before. Update the app's packages and push the environment again to receive it.
- d34a5e0: A row that does not fit a column of the lake's stream stays in the outbox and is counted, and the rows around it ship. The stream dropped it without an error, and it was then marked as shipped. A lake sink may answer `refused`: the rows it left out of the batch.
- a595ebf: The texts about a team with no card say that running apps serve up to the limit, and that paused apps resume within about five minutes of a card being added.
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
  - @substrat-run/control-plane-client@0.18.0

## 0.260.0

### Minor Changes

- cd15762: A push that asks for an accepted build is accepted whatever the size of its source: the control plane streams the snapshot to the builder, which keeps it as it arrives. Before, a source over 8 MiB encoded was built while the push waited. `SourceBuildService` gains the optional `acceptStream`.
- 1240470: An accepted build keeps whose push it is: its release is recorded in the audit log as the pusher's, not the builder's. A push by someone who may build for one scope alone is now accepted too, and judged within that scope's bounds when it is published. Such a build starts within two minutes of the push, as one that is waited for does, or ends asking for a new push. `SourceBuildService.accept` and `acceptStream` take the push (`SourcePush`), and the control plane API takes `serviceActor`.
- a325431: A connector field that declares `injectAs` is never handed to the app's code, in any call, a typed credential's trial included. A field without it still is, and the install review says that the app sees it. `injectsConnectionCalls` is accepted and has no effect. `callConnectionFor` no longer takes the role, and `connectCredentialDrainHandler` takes the host and the actor, so a credential that was stored is never reported to the app as refused.
- 964b962: The directory lake census counts the data sets keyed by several columns too: request days, cost days and meter days.
- ee65aed: A subject erasure in a child scope finds the person's store actors at the parent, whose sign-in the child's store calls are made under, and the router signs a person into a child's store (K-64, K-67). The sign-in readiness read names child scopes apart from the instances missing a sign-in.
- 6a3ead3: Staff can backfill the contract bindings of installs made before an install bound its contracts (`POST /contract-bindings/backfill`, one page of one app's installs per call, a dry run unless told otherwise). It records the contracts on the row an install already holds, binds where one install of the tenant fits, and names every other install with the choice its tenant has to make.
- 5e7e2de: An install binds its app's contract uses as its last step, with the person's choice of host or install where several fit, and an install whose binding would be refused is refused before anything is made. The binding route answers an install that uses no contract without reading the team's other installs, and exports its answer type and the binding decision. Where the app also takes its people from the app its contracts bind to, the two choices are one (`oneInstallChoice`): either answers the other, and two installs of that app are refused before anything is made.

  A peer binding is one row per app, whichever of a workspace app's two names it carries. Every write names it by the new kernel rule `peerBindingName` (the name the caller's running version declares in `calls`, else the registered one); `resolvePeerInstance`, the router's peer read and `peerBinding` find it under either name (`peerBindingFor`), so an install bound under the registered name is the one a call by the bare name reaches; and `setPeerBinding` takes a row the caller holds for the app under its other name along (`peerBindingWrite`). `peerBinding` answers the row's own name. A name that already means another app, by a row or by a live app registered as exactly it, is never taken for this one, unless a person picks by that name. `setPeerBinding` refuses a child scope as a target, as every call does, and no contract binding offers one.

- 80065ec: A contract binding now admits the install it binds. The directory records the contracts a binding was made for on its peer-binding row (`contracts`, read back by `peerBinding`), and `HostAdmin.contractBindingsTo` reads the live bindings to an install. Every reconcile and provision carries that list, an empty one included, and the install's deployment converges its bound markers on it (`applyContractBindings`): a marker for each listed install, every other tombstoned, each bound contract's offered keys seated for the calling app. `/internal/provision` and `/internal/reconcile` take `contractBindings` and answer what they did. The contract-bindings route writes the contracts onto a row already held to the same install, and it and a move on the peers panel reconcile the installs they touch at once, answering `seated` per binding. An install's receipt keeps the list its reconcile delivered (`Scope.boundShapes.contracts`, compared with the new `HostAdmin.contractBindingTargets`), so the sweep reconciles one whose bindings moved while it could not be told. `setPeerBinding` with an empty `contracts` records none, and picking an install on the peers panel binds the contracts the app uses and that install offers. `peerGrantsStatus` counts a bound contract's keys. The retire guard and the push check read the install a row names and the contracts it carries. A use is bound to one install: picking another app's install on the panel takes the contracts it offers off the row that held them, and `contract-bindings` refuses (`binding_held`) a contract another install already holds. `setPeerBinding` takes `keepHeld`, which refuses (`conflict`) to move a row that names another install, in the write's own transaction; the contract-bindings route passes it, so two binds at once keep the first.
- 5a8a1cb: A push of a version whose contract offer no longer fits, or no longer offers, a use bound to one of the app's installs is refused before the upload, naming the bound install, the contract and the field (another workspace's only as a count). A use that does not fit the version running now either is not held against the push.
- 80065ec: The install review shows the contracts a version defines, offers and uses, in its digest (now `install-review/2`), and a tenant's read adds which of its active installs each use would bind to and whether it fits. The console's admission review shows the contracts.
- b5437b5: The cost ledger records both Durable Objects of a scope in an app that runs both scope classes, so a scope served from a facet is billed for all it uses. The app names both at `/internal/scope-object-id`, `VerticalClient.scopeObjectId` is now `scopeObjectIds`, and a scope recorded before its app ran the second class is asked again once the bill shows an object of it that belongs to nobody. Nothing changes for an app with one scope class.
- 38d1f87: A named environment holds secret settings of its own (D-83, #3530). A setting the version it serves declares secret is given with `substrat environment set <name> <KEY>`, which asks for the value without echo or reads it from stdin, or on the environment's Settings tab. It is sealed before it is stored, listed by name only and never shown again, and delivered to the environment at once and on every serve; production's secrets are never carried. `KEY=value` is refused for a secret key and stores nothing. `HostAdmin.setEnvironmentSecret` and `openEnvironmentSecrets` are new, `setEnvironmentSetting` answers `hadSecret`, and an environment lists `secrets`. One new directory table, `environment_secrets`, empty until a secret is set.
- 847ae35: The limit of 32 waiting requests can be lifted for every app the platform delivers for directly, with one setting (`VERTICAL_INTENT_CAPS_BROKER=all`) instead of a list of apps. An app whose requests still wait for the scheduled pass, a preview and a named environment keep the limit.
- d02dea8: The platform can keep a fifth of its daily mail quota for sign-in mail, so one app's batch no longer stops people from signing in (#4374). The senders behind `send-email` and `connect-link-send` are told which app the mail is for. Off until the quota is set.
- 964b962: A model usage summary, a team's month and the model reconciliation read lines older than the directory's window from the lake, once its reads are on. `DIRECTORY_LAKE_READS` can name data sets, each with its own mode.
- 7aad3ed: `DELETE /tenants/:t/connections/:id/bindings/:scope` and `substrat connection unbind` take one app off a shared connection, leaving the connection and its other apps.
- 964b962: Request, cost and meter days older than the directory's window are read from the lake, once `DIRECTORY_LAKE_READS` is on for them. A platform-wide read that comes back short of what the directory recorded is refused.
- 00060eb: D-94: a person an app lets build in a scope pushes with a scope-builder credential (`mintScopeBuilderToken`, `scopeBuilderTokenAuth`), handed to the studio with the app's `allowed` answer. It reaches only the deploy routes, and a push is refused before anything is published unless it is a plugin whose every use the app serving the scope offers, it names no other app (`calls`, `people`) and imports no events by name, and an app already registered was recorded as built for that scope (`scopeBuildRefusal`). The directory records that scope on the app (`builtForScope`). Which app it may push, and that the scope is an active one, is judged before the build starts too (`scopePushTarget`), the directory refuses a registration for one scope on an app not recorded as built for it, and the build's source is kept in the scope's own studio workspace (`BUILT_FOR_SCOPE_HEADER`, the optional `builtForScope` of `SourceBuildService`), so a refused push changes no source of the tenant's.
- dbc41d1: A script's scopes, sweeper and delivery broker ask for a drain over a binding that names the app, where the uploader gives one, instead of with the shared credential (K-58 step 6, #3374). Off until `SCOPE_PROMPTS_SERVICE` is set.
- 54e7cb4: D-88's serving ceiling, off unless `BILLING_SERVING_CEILING=on`: when a team with no card on file writes usage, its month is checked against the ceiling (`BILLING_SERVING_CEILING_USD`, default 50), at most once per 15 minutes. Past 80% a warning notice is recorded once a month, and at the ceiling every tenant its payer pays for is held until the month turns and a stop notice is recorded; each notice goes to the control plane's `servingNotify` option, which the control plane wires to the dashboard's new `BillingNotices` entrypoint (a service binding, `BILLING_NOTICES`). The dashboard mails the team's active owners from its own roster, so no owner address enters the control plane; without the binding a notice is recorded and logged as unsent. A card, a staff clear (`POST /tenants/:tenantId/billing/serving-hold/clear`) or the month's turn ends the hold. Billing shows the ceiling and the hold, and the cost rollup takes an `onRecorded` hook.
- 2d3255b: The store envelope's version 1 is gone (K-67): a store call always names its actor. Contracts signs, parses and verifies version 2 alone (`SCOPE_STORE_ENVELOPE_VERSION` is `2`, and `issueScopeStoreEnvelope` requires `actor`), and both store entries refuse a version 1 call as malformed. `STORE_CALLER_ENVELOPE_V2_SCRIPT` (router), `STORE_PLATFORM_ENVELOPE_V2_SCRIPT` and `STORE_ENVELOPE_MIN_SCRIPT` (control plane) are no longer read. Removed from contracts: `SCOPE_STORE_ENVELOPE_VERSIONS`, `ScopeStoreEnvelopeVersion`, `STORE_SETTING_ALL`, `storeSettingSelects` and the `v` option. Removed from control-plane-api: `envelopeMin`, `envelopeV2Script` and `envelopeMinScript`.
- a0a232a: D-94: each studio admission is written to the admin log of the tenant holding the scope (`admitStudioBuilder`, admin action `admitStudioBuilder`), naming the scope, the app, the version that answered and the login's issuer and subject; the directory lake keeps only the app and the version. An app's `allowed` answer is returned only once its row is written.
- a6510fd: An app's own connector that declares `sweepConnection` is now called once per connection on every sweep, whoever runs it, where that used to need each connection swept from its own alarm. `VerticalConnectorDeps.connectionSweep` is gone. An install on an earlier major, and a connection a named environment owns, are still swept one binding at a time through their own version.

### Patch Changes

- f666521: `GET /observability/tenant-metrics` answers again. Its response-bytes sum gave Analytics Engine an `if()` with a double and an integer branch, which is refused with a 422, so the whole read failed. The public-reads query had the same mix.
- f633fe3: Many declared reads in one request: `ScopeStub.readTogether`, and `POST /api/reads` for an app that mounts its operations with `reads: true`. The request's log line names each read and how it ended.
- 393f0b7: A connection bound to several apps starts each sweep pass at the next one, so one with a long catch-up no longer keeps the others from being fetched at all.
- 3a3110e: A reap refused for its backup names a `reason` (`backup_empty`, `kept_copy` or `backup_failed`). The dashboard's app delete then says the app is offline, why its data is kept, and whom to contact, also when it is deleted a second time.
- a972a9d: A copy of a scope that stops half-way always expires after 30 days, and so does the copy taken before a single app is updated across a migration.
- cd15762: An accepted build whose release the control plane refuses as a conflict ends at once with that answer instead of being handed over four more times, and a release whose version label another build has already published is refused as one before anything is uploaded.
- 21ae836: Opening a connection's scope or attachments, its sealing keys, a rotation and a revoke can name the connection's tenant, and the platform's callers do. The hosted directory refuses a call that names another tenant (K-68).
- 415223a: `recordConnectionUse` takes the connection's tenant as an optional last argument, as the connector-state calls do, and the platform's pass hands each connector sweeper the tenant of the connection it sweeps (`of`). A vertical connector's calls and every sweep name it (K-68).
- dfd0f83: The production control plane may query the event lake: staff, and a team's owners and admins for their own team.
- 56e2624: Mail refused because the platform's daily sending quota is spent waits for the quota to return, up to 48 hours, instead of being given up on after about three.
- ca65733: D-80: a manager can list the tenants it provisioned (`GET /tenants/:tenantId/managed-tenants`) on the hosted platform. The control plane no longer reads `MANAGED_TENANT_LIST`; `managedTenantList` stays an option for a control plane run elsewhere.
- 009a25d: With the tenants' alarms owning custom domains, archiving an app also arms the unbind of any hostname still bound to it.
- 54e7cb4: The monthly overage charge (D-88) reads a team staff exempted with an end date as `exempt` instead of trying to charge a card it never saved, and refuses a month before January 2027, the first one charged.
- 5887016: Exporting an app reads it in pages, so exporting a large app no longer restarts it. An app's export file holds at most 32 MiB of data and a tenant's 64 MiB; past that it is refused and the app is backed up instead. A promote that is live but could not take an installed app's safety copy says so, instead of saying the new code failed to go live.
- f9fe0b4: A reap that takes a backup refuses (409, nothing wiped) when the copy holds none of the app's data, or when a kept copy in another script would be wiped without being in it. `backup: false` is the way past both.
- 1159002: `HostAdmin.connectionTenant` answers whose connection a provider's callback or a mail address belongs to. The hosted directory can answer it from its registry (`DIRECTORY_CONNECTION_LOOKUP`, off by default).
- e793a5b: `substrat serve --peer` binds the apps it serves by contract: an app that uses a contract is admitted by the served app that offers it, as a tenant's install is. `contractUseMisfits` says where an offer does not fit a use. `serve` also runs a served app's declared build in that app's own directory, so a peer with a build starts.
- 54e7cb4: A card the billing app reports (`set-payment-standing`) ends a team's serving hold at once, as a staff grant of `payment-method` does.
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
  - @substrat-run/control-plane-client@0.17.0

## 0.259.0

### Minor Changes

- be34991: A connector that declares `injectsConnectionCalls` holds no credential in its probe or its whole-connection sweep either: the platform injects it for the one connection the call is made for.
- de7f52f: An install binds each contract its app uses to a live install that offers it, as its peer binding for that install's app (`POST /tenants/:tenantId/scopes/:scopeId/contract-bindings`), refusing what the plan refuses, two installs of one app, and a different choice than a binding already held. Archiving an install a contract binding names is refused, through the archive route and through an app's own archive request, and so is moving it onto another app. `GET /tenants/:tenantId/scopes/:scopeId/bound-installs` answers that refusal before anything is removed: the dashboard's Delete reads it first, and Retire, there and in the console, archives before it releases a hostname. Deleting an organization clears the bindings between apps that hold each other, so none of them keeps serving, and logs one it could not take down.
- e326f84: `@substrat/studio.builder@1` (D-94): an app says whether a person signed in at its issuer may build in the studio for a scope. An app offers the contract in its model; the offer's keys are seated for the offering module's system principal, and only for a contract the platform calls (`PLATFORM_CALLED_CONTRACTS`). The deployment answers the platform at `/internal/platform-contract` (`answerPlatformContractLocal` on both hosts); the control plane asks at `/internal/builder/studio-builder` (`ControlPlaneClient.studioBuilder`), and the studio keeps an answer at most 300 seconds. All behind `STUDIO_TENANT_SIGN_IN`, set in no environment.

### Patch Changes

- 7be92d2: While a deployment accepts both credentials, a platform call with a valid one is served when the store that remembers used envelopes fails; the failure is counted.
- eb0693a: The connector-state calls take the connection's tenant as an optional last argument (`ConnectionOfTenant`); the hosted directory refuses a call naming a tenant the connection does not belong to, and the control plane's connector paths name it where they hold the connection.
- a284763: A first-party connection, a delivery's connection and a keyed sweep name the tenant they opened the connection by on its state calls, so the directory reaches the tenant's object without a lookup (K-68).
- 50072ee: A mail an app asks for is claimed before it is sent, so two drains holding the same request no longer send it twice, and a send whose settle was lost is settled instead of repeated.
- 6ce4608: An outside connector release whose live approval records an isolation condition unmet is refused on every use (#2614).
- 7f9e0ac: A team's payment standings apply in the order the billing app raised them: a newer standing waits while an older one for the same team is still being retried.
- 6e36215: The wire walk skips a version that has no stored manifest (`no-manifest`) and names it, instead of reporting it as a failure on every pass.
- Updated dependencies [be34991]
- Updated dependencies [6791e31]
- Updated dependencies [eb0693a]
- Updated dependencies [3c42929]
- Updated dependencies [6ce4608]
- Updated dependencies [16bd071]
- Updated dependencies [e326f84]
  - @substrat-run/contracts@0.253.0
  - @substrat-run/kernel@0.259.0
  - @substrat-run/control-plane-client@0.16.0

## 0.258.0

### Minor Changes

- 6bc5f69: `brokerHandOffRequired`: a push whose version would still need the old delivery path (no platform broker, or scopes that do not hand a sweeper's report to it) is refused with the adapter-cloudflare release to update to. Off by default (K-74, #3473).
- 586b68e: The install preflight reports, for an app that uses contracts, which live install of the tenant each use would bind to and what an install would be refused for (`contracts`), read from the offers the tenant's installs run. It refuses nothing yet. `appContractsOfManifestJson` reads a stored manifest's contracts.
- 7746a8f: The studio can ask for its sign-in at the issuer a scope signs in at (D-94), naming the tenant and the scope: `POST /internal/builder/studio-sign-in` (`ControlPlaneClient.studioSignIn`, `studioSignInFor` in control-plane-api), off until `STUDIO_TENANT_SIGN_IN` names the studio's hostname. A managed tenant's scope reap also removes the studio's client at its manager's auth-servers.
- f64d399: `WIRE_CREDENTIAL_WITHDRAW` (`off`, `canary:<app>`, `fleet`; off by default): an app's serving uploads carry values of their own in place of the shared legacy credentials.

### Patch Changes

- 84d0fe2: The D-88 change gate reads a team's month in a fixed number of rounds however many tenants the team manages, and keeps it for 60 seconds per team (`billingGateCache`, `gateAllowanceCache`); the card is still read on every change.
- d89bf7f: Deleting a preview no longer fails with 503 when its scope object is cold or was wiped a moment before: a wiped object keeps its nonce tables, and the control plane signs a call again and resends it once when the platform's entry could not verify it.
- 1e7d581: The wire readiness report and the flip's gate say why a count could not be read (the log store timed out, was busy, or refused the query with its HTTP status), never the store's own text.
- Updated dependencies [d6cd8c2]
- Updated dependencies [586b68e]
- Updated dependencies [9b4fb38]
- Updated dependencies [95ead02]
- Updated dependencies [6c06d47]
- Updated dependencies [5b27b96]
- Updated dependencies [7746a8f]
  - @substrat-run/kernel@0.258.0
  - @substrat-run/contracts@0.252.0
  - @substrat-run/control-plane-client@0.15.0

## 0.257.0

### Minor Changes

- 22ca6c0: K-68: the staff team list and a hostname's claim are read from the directory registry — a summary row per tenant that the tenant objects will project into it (nothing projects yet, so the list stays empty and `GET /tenants` stays the staff list), and `GET /directory-registry/tenants` and `GET /directory-registry/hostnames/:hostname`, staff only and each on the access log (`listRegistryTenants`, `readHostnameClaim`).
- 00afcf5: K-69: a team's platform usage breaks each app's fixed-cadence rows out of its rows written and read as a "scheduled wakes" line (`scheduledWakes`, `scheduledWakesCounted`), priced as the rows it came from, so the total is the same; the dashboard's usage view shows it.

### Patch Changes

- cb9640e: A call from another app reaches the app's home scope when the tenant runs several installs of it, where it was refused as ambiguous (K-64, #3625); a child scope is never the instance a call or a binding reaches. A resolution that chose the home scope says how many installs it chose among (`among`). The people binding, event edges and their replay lever keep needing exactly one install.
- 58b091d: The fleet walk writes no script from a settings read it cannot recognise as that script's own (empty, or without its vertical and version settings), so a release never records a stripped script as current.
- Updated dependencies [f44afc9]
- Updated dependencies [89b0727]
- Updated dependencies [22ca6c0]
- Updated dependencies [00afcf5]
- Updated dependencies [cb9640e]
  - @substrat-run/contracts@0.251.0
  - @substrat-run/kernel@0.257.0

## 0.256.0

### Minor Changes

- f193c5f: Add a card in Billing (D-88): an owner or admin opens Stripe's page that saves a card for the team, and the portal where it is replaced or removed, through the platform billing app's own Stripe connection. On the way back the card is read from Stripe at once. Behind `BILLING_CARD=on` with `BILLING_APP`, off by default. Nothing is charged yet.
- 131b38d: The monthly overage (D-88): staff charge a month that has ended, and each team holding a card is charged what it used past its free allowance, cut to whole cents, as one Stripe invoice on its saved card. A month is charged once per team, however often it is run. Behind `BILLING_OVERAGE=on`, off by default.
- a0dce40: A failed connector call may say how long the refuser asked to be left alone (`retryAfterSeconds`, at most a day), and `connectorCallFailureOf` reads it off a throw's `retryAfter`. `ConnectorCallFailed` holds it as `retryAfter`, where the email relay reads a sender's, so a send that answered its throttle is retried no sooner than one that threw it.
- b1e5c87: The drain is retired (`DELIVERY_DRAIN_RETIRED`) only for a scope whose running version was recorded at push as handing a sweeper's report to the delivery broker: `platformBrokerSweepHandOff` on the stored manifest, decided from the bundle by `platformBrokerSweepHandOffDecision` (it carries `PLATFORM_BROKER_SWEEP_HANDOFF_MARK`, adapter-cloudflare 0.255.0 and later), and read by the host's new `scopeLeavesDrain`. A version pushed before the record, or built on an older adapter, keeps the drain.
- c4617cb: Add the install review read (`GET /tenants/:tenantId/install-review`): what a version of an app asks of the tenant that installs it, with a digest over all of it, for a listing's approval and an installer to read. Its owner and staff read it for any one version, a pending one included, at `GET /verticals/:slug/versions/:id/install-review`.
- 7307a8e: K-70: the access log is windowed on its lake copy (owner decision 2026-12-08, #3481). `prunableDirectoryDatasets` admits it without a history-read switch (`DIRECTORY_LAKE_WINDOWED_ON_COPY`); the admin log is still never pruned on its projected copy. `DIRECTORY_LAKE_PRUNE` stays off.
- 08d3799: K-70: a read-only census of the directory lake. `HostAdmin.directoryLakeCensus` reads the keys of the rows a prune of a data set to its window would delete, with the prune's verdict, and `GET /directory-lake/census` names each one the lake does not hold.
- 91b625f: A staff admission of a version may carry the digest of the install review it was made on (`POST /verticals/:slug/versions/:id/admit` with `{ review: { digest } }`). The admission's admin-log row records it, and the control plane refuses one whose digest the version's stored rows no longer give (`install_review_stale`). An admission without one is judged as before.
- 60e2c97: A team's month against its free allowance counts the tenants it provisioned, itemised in `managed`; a managed tenant's own read names the team it is billed through (`billedThrough`), and its changes are judged by that team's card and month (D-80).
- f6146e5: A manager can list the tenants it provisioned (`GET /tenants/:tenantId/managed-tenants`), behind the `managedTenantList` option (off by default; `MANAGED_TENANT_LIST=on` in the control plane). `HostAdmin.listTenants` takes a `provisionedByTenant` filter.
- 0215242: A team that pays for managed tenants reads its monthly overage invoice itemised: a line for its own usage, one per managed tenant and one taking off the free allowance (`overageLines`).
- 53ce91b: Planima's sweep can run as its own script, one binding to a call (`PLANIMA_SCRIPT_ROLES`, `planimaSyncOfPages`); `sweepFirstPartyConnection` takes `bindingsPerCall` and carries an answer's own writes into the next call of the sweep.

### Patch Changes

- 7a8debb: contracts: `DEPLOY_CLIENT_HEADER`, `deployClientHeader` and `deployClientOf`, the label a deploy client names itself with (D-66).
  cli: `substrat push` names itself and its version on the deploy request.
  control-plane-api: the deploy route writes one `deploy-build` line per build, accepted or waited for, with the client that asked.
- 2896605: A broker-live scope whose intent caps are lifted (B18, K-74) refuses at nothing: the 256-row and 4 MiB ceiling, and the reserve a routed connector delivery left for the module's own intents, are removed now that the drain reads pending intents in pages (#4183). Removed from the kernel: `MAX_PENDING_BROKER_LIVE_REQUESTS`, `MAX_PENDING_BROKER_LIVE_BYTES`, `BROKER_LIVE_MODULE_RESERVE_ROWS`, `BROKER_LIVE_MODULE_RESERVE_BYTES`, `PENDING_INTENT_LOAD_SQL`, `pendingIntentLoadOf`, `PendingIntentLoad`, `brokerLiveRoomRefusal`, `brokerLiveRoutedRoomRefusal` and `assertBrokerLiveRoom`. Every other scope refuses as before.
- 352e3b1: A team's month past its allowance is charged once, whichever Stripe connection the billing app is on: the overage run reads what the app's other Stripe connections recorded for the month before charging through the current one.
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

- 3d0fd7a: A team's free allowance (D-88): Billing shows this month's usage at the platform's price against 5 USD free, with what is left or over. The control plane answers it at `GET /tenants/:tenantId/billing/allowance`, behind `BILLING_ALLOWANCE=on`. Nothing is charged yet.
- 7849297: Changes past the free allowance (D-88): a team past this month's 5 USD with no card on file is refused pushes, deploys, promotes, previews, environments, new apps and studio changes, with a message telling the owner to add a card in Billing. Running apps keep serving. Behind `BILLING_GATE=on`, off by default.
- 1ac9295: A team's card on file (D-88): the platform's billing app tells the control plane whether a team has a card through a new `set-payment-standing` request, and the control plane grants or revokes the team's `payment-method` entitlement. Only the app named by `BILLING_APP`, in its own tenant, is admitted; unset, the request is not handled.
- a7444b8: The drain can be retired per live tenant or app (K-74, G). `DELIVERY_DRAIN_RETIRED`, off by default, leaves every pending intent of a live scope it names to the broker, from any kick but the broker's own. Each pass writes a `delivery-drain-retired` line counting what the drain would have run. The drain engine takes `brokerOverdueBefore` and reports `brokerOverdue`.
- 677cd85: Issuer mail can be proven on the broker (K-74). An issuer answers `GET /internal/delivery-mode` with the mode it holds, read without telling it anything (`IssuerDeliveryModeState`, `ISSUER_DELIVERY_MODE_PATH`), and `VerticalClient.issuerDeliveryMode` reads it (an issuer from before the read, answering 404 or 501, is unacknowledged). Retirement readiness then answers an issuer's mail `broker` only when the control plane routes it to the broker and the issuer acknowledges the live fence; otherwise `unsupported`, naming which half is missing.
- 129bd24: K-67: a preview's sign-in record follows the version it serves, so an older push's delivery records nothing (#4134), and a subject erasure that names no sign-in finds the person's own: the issuer the directory records and each login the app binds to them (`/internal/people/logins`, `HostAdmin.scopeSignIn`, `personLogins`).
- 0e7930c: The uploader can give a listed app's script its own lake writer's bindings (K-74): the outbox stream, the control plane's sealer with the app in its props, and the row shape (`lakeWriter` on the uploader; `OUTBOX_LAKE_BINDING`, `OUTBOX_LAKE_TRACE_ID_BINDING`). Off unless `DELIVERY_BROKER_LAKE_WRITER_APPS` names an app.
- 598be9e: The platform drain reads a scope's pending intents in bounded pages (#4183): `ScopeHost.listPlatformRequestPage`, `readPendingPlatformRequestPage`, a paged answer on the vertical's pending route, and `VerticalClient.listPlatformRequestPage`, which reads an older deployment's whole list as one page.
  A row's stored bytes (`PLATFORM_REQUEST_ROW_BYTES_SQL`, which the page bound and the broker-live budget share) now count every column, its id, status, attempts and instants included, since a restored row carries them as stored.
- 54e9ba1: `payerOf` and `payerSql` say which tenant pays for a tenant: the root of its provisioning chain (D-80). `provision-tenant` refuses a provisioner already `PAYER_ANCESTORS_MAX` (3) levels deep.
- fafebb0: One pending platform intent by id (`ScopeHost.getPendingPlatformRequest`, `readPendingPlatformRequest`, `id=` on the vertical's pending route, `VerticalClient.getPendingPlatformRequest`). The connect doors read the request they redeem this way instead of the scope's whole pending list; an older deployment's whole list is searched as before.

### Patch Changes

- e077e27: The broker's lake receiver can ship a scope's events from the app's own script, sealed and stamped through the platform's sealer, where the uploader bound the outbox stream and the sealer (K-74). The Pipelines event sink moves into the kernel; control-plane-api re-exports it.
  The writer splits a batch into seal calls under both of the sealer's bounds, `LAKE_SEALER_MAX_ITEMS` and `LAKE_SEALER_MAX_CHARS` (now in contracts), so a backlog of large payloads is not refused as one call.
- bdd1d5c: A staff read, `POST /sign-in-records/readiness`, pages an app's active and suspended scopes and names those with no recorded sign-in (K-67), the check before an app is listed for person store calls.
- 9ec8648: The K-67 store settings (`STORE_CALLER_ENVELOPE_V2_SCRIPT`, `STORE_PLATFORM_ENVELOPE_V2_SCRIPT`, `STORE_ENVELOPE_MIN_SCRIPT`) also take `all`, selecting every store script; one exact script name stays the canary form.
- c58a2ee: The wire cutover counts read every `wire` line again: grouped only by fields every line carries, with refusal reasons read in a second query, so an accepted line (no reason, no fault) is no longer dropped and the `signed-only` gate can see signed calls.
- f7cdcd4: The signed-only gate's clean-count window is a control-plane setting, `WIRE_CUTOVER_WINDOW_HOURS` (1 to 168 hours, the week by default).
- e6ec6c9: The wire capability record says whether a deployment's entry admits the internal MCP line's caller row, and the readiness report and `wire-keys version2-preflight --mcp-line` list what blocks the router naming it (#4159).
- 780e97f: The wire readiness report counts the up-calls that arrived on the shared credential, per script and family, beside what each script's route text says it can call, and holds the credential's withdrawal while any arrive.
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

- 2fd5b6f: A container pass's public reads are counted against the daily budget per (tenant, app) the app's worker reads share (D-86, owner decision 2026-12-09): contracts adds the `PassPublicReads` binding's names and schemas, the egress worker exports the entrypoint, the uploader binds it to a pass-box script with the app in its props where the control plane names the egress worker's service, and the pass box admits and settles each hop through it, refusing a read past the budget with a 429.
- 3e7d269: Installing an app that takes its people from another app of the team (K-63) now lets the person choose which install of that app it takes them from, when the team has several. `POST /tenants/:t/scopes/:s/people-master` takes an optional `{ "targetScopeId" }` naming the chosen install, binds it when it is a live install of the master in the tenant, and refuses it with `409` otherwise; a binding already held is still never replaced. The dashboard's install form asks **People from** when there is a choice to make, and a resume of an install that stopped part-way asks again.

### Patch Changes

- e2ba156: A push whose client does not send its snapshot last (`x-substrat-snapshot: last`, a CLI older than 0.85.2) is read whole only up to 24 MiB (`BUFFERED_SOURCE_REQUEST_BYTES_MAX`). A larger one is refused with 413 and a problem document telling its caller to upgrade the CLI, which streams the snapshot to the builder: by its declared length before any of it is read, and by counting as it is read when it declares none. Such a push of about 35 MB used to exhaust the control plane's memory (Cloudflare 1102) instead.
- Updated dependencies [e10c654]
- Updated dependencies [2fd5b6f]
  - @substrat-run/kernel@0.254.0
  - @substrat-run/contracts@0.248.0

## 0.253.0

### Minor Changes

- 2af1c05: Installing an app that takes its people from another app of the team (K-63) binds it to the team's install of that app. The control plane's new `POST /tenants/:t/scopes/:s/people-master` reads the running version's `people` master and, when the team has exactly one live install of it, records it as the app's peer binding for the master, so the person question keeps reaching that install after a second one is added, and refuses rather than moving to another when it goes away. No install, several, or a binding already held writes nothing, and the answer (`peopleMasterBinding` in contracts) says which. The dashboard's install and resume end with a **Bind where its people come from** step that calls it, and an unbound app still installs.
- 2b7a4dc: A named environment has settings of its own (D-83, #3530). A person gives it a value for a setting the version it serves declares, neither a secret nor a model choice, with `substrat environment set <name> KEY=value` (`PUT /verticals/:slug/environments/:name/settings/:key`, `DELETE` or `substrat environment unset` to stop delivering it; `HostAdmin.setEnvironmentSetting`, audited with the key and never the value). It is delivered to the environment's scope at once and again on every serve, after what the app carries from production (`previewCarry`), so its own value wins, and production never sees it. `substrat environment ls` lists the keys. New in contracts: `setEnvironmentSettingBody`, `ENVIRONMENT_SETTINGS_MAX`, `ENVIRONMENT_SETTING_VALUE_MAX` and `settings` on an environment; in the kernel: `setEnvironmentSettingIn` and `APP_ENVIRONMENT_SETTINGS_COLUMNS`.
- 5b670f6: A pushed source snapshot names the files the platform's builder already holds by their SHA-256 instead of carrying them (#4196). The builder's image keeps its own checkout by content and lists it at `GET /source-builds/held-files`, behind the builder's `SOURCE_HELD_FILES` switch, off by default; `substrat push` asks for a snapshot of 2 MiB or more and sends the rest inline, and sends every file inline to a platform that lists none or no longer holds one it named.
- 1637dc4: The uploader can give a pushed script the broker relay's hosted transport (#3491): with `supervisorRelay: { service }` set, every script that carries the platform's delivery broker is bound to the router's `SupervisorRelayCalls` as `SUBSTRAT_BROKER_RELAY`, with the app and the version's declared `substrat.calls` in the binding's props. Unset, nothing is bound. `VerticalBundle` carries the version's `calls`.

### Patch Changes

- 584f3c4: A push that asks for its build to be accepted (`substrat push --async-build`) and sends its snapshot last is read whole, and accepted when its source is within 8 MiB, up to 17 MiB as sent (`ACCEPTED_SOURCE_REQUEST_BYTES_MAX`). It used to be accepted only up to 8 MiB as sent, so a source just under 8 MiB, with its paths and JSON framing on top, built while the push waited. A larger request still streams to the builder unread.
- 2d3a825: An erasure at the app a tenant's people come from now reaches the apps that take their people from it when the tenant pushed them itself (K-63). Such a push registers `<tenantSlug>/<slug>`, while `substrat.people` names its master by the bare slug, and the fan-out compared the two exactly, so it found no dependent and left the person's login and seat rows in each. It now reads the two spellings as one app, by the rule peer calls already use.
- 5451fcd: The install preflight finds a tenant's install of an app it pushed itself. Such a push registers `<tenantSlug>/<slug>`, while `calls` and `people` name the bare slug, so the preflight reported the app the version calls, or takes its people from, as missing while the tenant ran it. It now looks it up under both spellings, as the peer call resolves it, and reads each install's major under the name it is registered as.
- c223c24: A public read follows its redirects in the platform, at most five (D-86): contracts adds `PUBLIC_READ_MAX_REDIRECTS` and `publicReadRedirect`, and a container pass's box follows each read's chain itself, judges every next hop by the public-read rule before anything is sent to it, and refuses a sixth redirect, whatever the client asked for. The supplied pass box in the platform entry is re-emitted with it.
- Updated dependencies [2af1c05]
- Updated dependencies [2b7a4dc]
- Updated dependencies [5b670f6]
- Updated dependencies [af3f2f3]
- Updated dependencies [c223c24]
  - @substrat-run/contracts@0.247.0
  - @substrat-run/kernel@0.253.0

## 0.252.1

### Patch Changes

- d504f6a: A push's snapshot no longer passes through the control plane's memory. `substrat push` writes the snapshot as the request's last key and says so (`x-substrat-snapshot: last`). The control plane then reads and judges only the fields before it, and streams the rest on to the builder, refusing the request as it streams if it leaves that shape: a key twice, a key after the snapshot, anything after the closing brace, or more than `SOURCE_REQUEST_BYTES_MAX` bytes. The builder refuses a request whose fields differ from the ones the control plane judged. A push of about 35 MB failed with Cloudflare error 1102 because the control plane held its snapshot as text and parsed at once. A CLI that does not send the header is read whole, as before. `@substrat-run/contracts` adds `sourceBuildScalars`, `sameSourceBuildScalars`, the header constants, `SOURCE_REQUEST_BYTES_MAX` and the optional `SourceBuildService.buildStream`.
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

- 5054c19: A push's source goes to the builder as the control plane received it, rather than parsed, serialised again and encoded, so the deploy route holds the snapshot twice at its peak rather than three times. A push of about 34 MB or more went over the control plane's memory limit and failed with Cloudflare error 1102. `SourceBuildService.build` takes the received request as an optional fourth argument.
- Updated dependencies [5054c19]
- Updated dependencies [353ad2b]
  - @substrat-run/contracts@0.245.0
  - @substrat-run/kernel@0.252.0

## 0.251.0

### Minor Changes

- 88eafb3: A pasted connection credential is typed into a form the platform owns, so the app never holds it (#3374 decision (b), the write-only door, #3476). An operation calls `requestConnectCredential(ctx, { provider, fields })` from `@substrat-run/kernel` after its own check, and its worker sends the browser to `connectCredentialUrl` (re-exported from `@substrat-run/vertical-host`). The control plane's form probes and seals what the person types with the upsert relay's own core and answers with `connection.credential-stored` or `connection.credential-refused`. It runs behind a switch that is off by default (`CONNECT_CREDENTIAL_FORM=on`); off, the form stores nothing and each request is refused with its event. `openConnectCredentialForm`, `submitConnectCredentialForm` and `connectCredentialDrainHandler` are the control-plane-api half. vertical-host's `upsertConnection` deprecation note names the replacement.
- 8d25208: D-85: a container pass is priced at Cloudflare's list price for what its instance holds, times the markup in force (100 % by default, 0 % for a preview); `containerPassCostOf` and `containerPassPriceOf` replace the placeholder `CONTAINER_PASS_RATES`. A subject erasure that ends a pass's run now closes and announces its record (`job.pass-ended`, `lost`), and a scope copy closes the records it carried without announcing them. Behind settings that are off, the control plane serves a tenant's priced passes from the lake (`GET /tenants/:tenantId/container-passes`) and a preview create restores a reaped pass-box application (#4107).
- d38d8d2: A manager can read the usage of a tenant it provisioned, as amounts only, behind the `managedTenantUsage` option (off by default; `MANAGED_TENANT_USAGE=on` in the control plane).
- 5b732ab: `substrat.dependencies`: one entry per other app an app depends on (`{ app, people? }`), which push folds into `calls` and `people` and records on the deploy manifest.
- 9ea4990: The router can confirm a store call's proof with the scope it routes to before it signs the call (B5): `confirmStoreProof` in the kernel, `storeProofConfirmLocal` on both scope hosts, `/internal/store-proof-confirm` in vertical-host, the path admitted for the router's signature, and the router's `STORE_PROOF_CONFIRM` setting, off by default. The egress worker passes the dispatch's deployment to the router with each store call.
- 1ce79a1: The wire readiness report compares, per deployment, the requests the router dispatched with the `wire` lines its entry wrote, and names a version whose entry wrote none; the router's request line names the deployment it dispatched to.

### Patch Changes

- 072f479: A supervised scope's facet can reach the internet through the egress gate, behind a setting that is off by default, and the gate reads a claimed tenant for its rate limit and log line alone.
- 7740fd7: K-66 amended (#4149): a router route delivered on the internal MCP line to `/api/mcp` may name its caller — the master app, its scope and the person (`person:` and the bearer's digest) — and the platform entry records it for the receiver (`wireVerifiedCallerOf`). Anywhere else a route naming a caller is still refused as `caller`. New in contracts: `wireCallerShapesOf`, the rows the signer and the verifier hold an envelope to. The router signs the row only when `MCP_LINE_CALLER` is `on`, off by default, because an entry built before this refuses it.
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

## 0.250.0

### Minor Changes

- feaa989: The directory records the sign-in each app instance was delivered, and the router verifies a person's token on a store call against it (K-67, #3567). Each delivery of `substrat:auth` (the configure route, a managed tenant's provision, a preview's login) records its issuer and the app's own client, never the secret, on the scope's row (`HostAdmin.recordScopeSignIn`, optional and audited, implemented by the Cloudflare host; a reap clears it). The record rides the resolved route (`RouteTarget.signIn`, and `sign_in` on a KV route entry, present only when one is recorded) to the router, which hands it to egress with the dispatch, and egress passes it back as the store call's caller. It replaces the router's own per-app setting, which is removed. Off by default: the control plane records only with `SCOPE_SIGN_IN_RECORD` set to `on` (off, a delivery of `substrat:auth` clears any record instead), nothing is backfilled, and until an instance's next delivery a store call naming a person is refused, as before. With it on, one delivery at a time holds the scope until its record (`HostAdmin.beginScopeSignIn` and `abandonScopeSignIn`, optional, over a new directory table `scope_sign_in_holds`, at most a minute): another delivery is refused with a 409 problem document meanwhile, a delivery that changes the record clears it as it begins, a held delivery is aborted after 45 s (`configureInstance` takes an optional `deadlineMs`), and for ten minutes after a hold left unreleased every delivery records null, so the directory never records an older sign-in over a newer one. New in contracts: `scopeSignIn` and the `recordScopeSignIn` admin action. The pure SQLite directory carries the two new columns and records nothing.
- 9b11546: K-67, off by default: a generated entry's store call from a route of the app's own can be the signed-in person's without route code asking. `workerDoor` takes `storeCalls(env)`, which decides who a `door.storeCall` naming no `onBehalf` is for (`'person'` obtains the session's token as `onBehalf: 'session'` does, and keeps sessions' refresh tokens), and `onBehalf: 'app'` makes the app's call regardless. `renderEntry` (and `substrat entry`) writes it for an app declaring scope stores and routes, read from `SUBSTRAT_STORE_CALL_PERSON`, which the uploader binds only for the apps the control plane's `VERTICAL_STORE_CALL_PERSON` names (exact app IDs, none by default, never fleet-wide). `oidcRpAuthProvider` takes `keepRefreshTokens: false`: with a refresh store, nothing new is asked for or kept and logout still deletes a kept row; `sessionToken` answers `reauth` for a session that keeps no refresh token before it asks the issuer anything.

### Patch Changes

- Updated dependencies [64e5134]
- Updated dependencies [feaa989]
- Updated dependencies [9b11546]
  - @substrat-run/contracts@0.243.0
  - @substrat-run/kernel@0.250.0

## 0.249.0

### Minor Changes

- b480646: A child scope follows its parent onto another script, behind `childScopesFollow` (off by default; `CHILD_SCOPES_FOLLOW=on` on the control plane): a child is born on its parent's script and version, moves after its parent onto the newest major (`adopt-major`) and onto an environment's own script, and is never moved between majors alone (K-64).
- 3c421d6: A checkout opened inside a vertical's request is a role of the connector call contract (`checkout`, #3377): contracts adds it to the first-party call, `firstPartyCheckout` makes the call over the opened connection with the live ledger and the scope's door beside it, Stripe serves it (`stripeCheckoutCalls`), and the control plane takes that path for a provider in `CONNECTOR_CHECKOUT_CALL`, unset everywhere.
- 5b35ebd: A connector's `reconcile` may answer what it lands instead of being handed a door into its scope (#3377): contracts adds `land` and `holds` to an ok call answer, `withCarriedState` checks the held rows live, lands each in the call's one scope as the connection, then applies the writes, Stripe's sweep answers that way (`stripeReturnCalls(…, { carried: true, answered: true })`), and the control plane takes that path for a provider in both `CONNECTOR_STATE_IN_CALL` and `CONNECTOR_LANDING_IN_ANSWER`, unset everywhere.
- 8c43a57: A first-party connector's state can travel in the call instead of beside it, the state half of a hop (D-73, #3377). `withCarriedState` carries the rows a connector names, holds a lease on a call that writes (a routed delivery that finds it held is deferred, spending no attempt), and applies only the writes the call may make, fenced on that lease. A connection's state gains `putFenced`. Scrive's dispatch, activity read and reconcile serve the ledger their call carries and answer their writes when no live ledger is handed (`scriveCallState` names the rows), and the control plane carries it behind `CONNECTOR_STATE_IN_CALL=scrive`, which no environment sets. Off, the ledger is handed live, as before.
- 6a054a9: A connector call can answer a compare-and-swap write of its connection's state, the third hop role of D-73 (#3377). Contracts' `connectorCallStateSwaps` is an optional `swaps` on an answer: each writes its value only while the row still holds what the call was carried, and one that lost is dropped. `withCarriedState` applies them for a call that holds no lease, over the rows it carried and only those, and refuses a swap under a lease, beside a plain write or on a projected read. Stripe's sweep reconcile serves the rows its call carries (`stripeCallState`: its checkout row and its scope's binding) and answers its write of the row as a swap; a checkout Stripe no longer has is marked missing by the pass. `firstPartyPassReturnDoor` takes a connector's `carriedState`, and the control plane carries Stripe's rows behind `CONNECTOR_STATE_IN_CALL=stripe`, which no environment sets. Off, the ledger is handed live, as before.
- 24f2ef9: D-86: a team's public reads now include its containers' — the `egress` lines each app's pass box writes, counted into a cached cube per app script and summed into the same rows as the egress meter's.
- 4fc8ae0: D-86: a team's public reads per app and host — `GET /tenants/:id/public-reads` on the control plane, read from the egress meter when its dataset is named, and a card on the dashboard's Pulse view that shows only when the plane answers. The egress worker meters a public read refused because no budget could count it as `unbudgeted`, so the card's over-budget count is only reads refused for a spent budget.
- 5409069: An approved outside connector release can be called (#2614). Contracts define the connector worker protocol, major 1 (`outsideConnectorCallRequest`, `outsideConnectorCallPath`, `outsideConnectorResultOf`): the D-73 call narrowed to the declared roles, never a credential value, no configuration. `callOutsideConnector` admits the release on every call, refuses an undeclared role, sends through a transport it is handed and refuses an answer outside the protocol. The control plane keeps release bytes behind `OUTSIDE_CONNECTOR_RELEASES=on`, off by default; without it the routes answer 501 as before.
- 913465f: Process v1, behind a switch that is off by default (`processResume`, `SUBSTRAT_PROCESS_RESUME=on`): a process checks the entity it holds on resume and fails when a write its hold admitted changed it; it then undoes its steps, except an undo that could replace that write, which is left as needs action while the others run. A process that holds nothing fails once its deadline (its start plus `holdMs`) passes, and undoes its steps.

### Patch Changes

- 5bb84bc: The egress gate refuses every address literal as a platform rule (`isEgressAddressLiteral` in `judgeEgress`), and `defineEgressGate` given no deny list is fed the platform's from `SUBSTRAT_PLATFORM_DOMAINS`, refusing every call when it names none. The packaged gate is re-emitted. The gate is still bound nowhere.
- 272116a: The control plane's refusals, errors and log lines say app instead of vertical, a namespaced connector instead of a vertical-defined one, and the lake's query engine where they said engine (D-75).
- e14e07d: A container pass's record goes to the lake (D-85, K-70), behind the pass-record switch that is off by default (`SUBSTRAT_PASS_RECORDS=on`, `passRecords` on the pure host). Each close of a pass record is announced in its own transaction by a kernel-authored `job.pass-ended` event (`jobPassEndedPayload`, frozen at schemaVersion 1: the pass, its run, app and version, runtime and instance type, start, end, duration, outcome and egress per host). The claim that takes a vanished pass's run over closes its record as `lost` at its last stamp in its transaction. The platform's pass box counts each request its container sends out on the open record, by host (`_substrat_job_pass_egress`, at most 100 hosts a pass, the rest under `*`), through the scope host's new `recordContainerPassEgress`. The kernel exports `closeJobPass`, `loseVanishedJobPasses` and `recordJobPassEgress`, which both adapters' job stores run.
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

- ee5c6c5: A mailed connect link is asked for by writing (K-58 step 6, #3374 decision (b)). An operation calls `requestConnectLink(ctx, { provider, to, subject, message })` from `@substrat-run/kernel` after its own check, and the platform mints the link and mails it through its own sender, so the link's URL never reaches the app; it answers with `connect-link.sent` (the link's id and expiry) or `connect-link.send-refused`. The control plane runs it behind a switch that is off by default (`CONNECT_LINK_SEND=on`); off, each request is refused with its event. `mintConnectLinkUrl` and `connectLinkUrlOf` are the mint core the relay and the new handler (`connectLinkSendHandler`) share. vertical-host's `mintConnectLink` and `listConnectLinks` deprecation notes name the replacement.
- 56ec35d: D-85: a scope can record each container pass (what it ran on, from when to when, how it ended), read back with `jobPasses`, behind a switch that is off by default (`passRecords`, `SUBSTRAT_PASS_RECORDS=on`), and a pass is priced from a dated rate whose figures are a placeholder of 0 (`containerPassPriceOf`).
- eaebbfa: A named environment can be paired with an environment of another name of a target app (D-83, #3530). A person pairs it per target app with `substrat environment pair <name> <app> <env>` (`PUT /verticals/:slug/environments/:name/peer-pairs/:target`, `DELETE` to pair it by name again; `HostAdmin.setEnvironmentPeerPair`, audited), and every peer resolution then reaches that environment in place of the one of its own name. It is never production at either end and never falls back to the same-named environment. Off by default: a pairing can be made only on a control plane with `ENVIRONMENT_PAIRED_PEER_CALLS` set to `on` (`environmentPeerPairs`), and taking one away is never refused. New in contracts: `setEnvironmentPeerPairBody`, `PEER_PAIRS_PER_ENVIRONMENT_MAX`, and `peerPairs` on an environment; in the kernel: `setEnvironmentPeerPairIn`, `environmentPeerPairIn`, `APP_ENVIRONMENT_PEER_PAIRS_COLUMNS`.
- 647fe27: A named environment whose target app has no environment of its name can be answered from recorded calls (D-83, #3530). A person gives the environment a scrubbed recording of that app's answers with `substrat environment record <name> <app> <file>` (`PUT /verticals/:slug/environments/:name/peer-recordings/:target`, `DELETE` to take it away; `HostAdmin.setEnvironmentPeerRecording`, audited without the recording; the directory scrubs what it is given whatever its `scrubbed` mark says, `scrubbedPeerRecordingOf` in the kernel). The router answers a call whose operation and input match a recorded entry exactly and dispatches nothing (a recorded input keeps each redacted value as a digest of the original, so two inputs that differed never share an answer); a call the recording does not hold, or one made for a person, is refused, and production is never called in its place. Off by default: the router answers from a recording only with `ENVIRONMENT_RECORDED_PEER_CALLS` set to `on`, and until then such a call is refused as before. New in contracts: `peerRecording`, `scrubPeerRecording`, `answerFromPeerRecording` (both now async), `scrubJsonValue`, `digestScrubJsonValue`, and `peerRecordings` on an environment.
- 2c10a90: A promote can warm the installs in use before a person's first request has to (K-69). `reconcileWarmupPlan` lists a vertical's installs whose provision receipt is behind the version they run, leaving out the ones the stale-scopes report calls idle, and `reconcileWarmupEnabled` reads the `PROVISION_RECONCILE_WARMUP` setting. The control-plane API takes a `startReconcileWarmup` option, called after a promote serves a version on prod. The control plane runs the warm-up in an object per app, which wakes each listed install through its own drain, a batch at a time from its alarm. It is off until `PROVISION_RECONCILE_WARMUP` is `on`.
- 93bd52a: A store script can be uploaded with an envelope minimum (`envelopeMin: 2`, K-67): both store entries then refuse a validly signed version 1 call before the driver runs. The control plane binds it on one named script only, and by default on none.
- a960fd0: A subject erasure can name the person's sign-ins (K-67): the control plane computes their store actor under every actor key it holds (`storeActorKeysFrom`, `storePersonActors`) and hands those to each store's `substrat.erase` as `actors`, beside the subject. With no key held, such an erasure is refused before anything is erased.
- 47476d9: A trace read can take a trace's events from the lake by the trace id each carries (`traceEvents: 'lake'`), beside the invocations its log lines name, so a trace past Workers Logs' retention still finds its events. The control plane turns it on with `LAKE_EVENTS_TRACE_ID=on`, the setting that writes the column; off by default.
- 0f46b43: The flip to `signed-only` (K-58, RFC wire-signing follow-on 7), behind the control plane's `WIRE_DOWN_CHANNEL`, off by default: a fleet walk gives `signed-only` only while the cutover counts are clean and the lists hold standby keys, an upload follows the walk, and each script needs a bundle whose scope host keeps nonces (`nonceStore` on the capability record). The readiness report reads the counts, and its `signed-only` gate is no longer advisory.

### Patch Changes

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

## 0.247.0

### Minor Changes

- 46f1028: A vertical-defined connector can hold no credential on its scoped calls (Track D): `injectedConnector` in `@substrat-run/vertical-host/connectors` declares `credential: 'injected'`, and `bind`, `sweep` and `dispatch` get a context without `secret`. The declaration refuses one whose secret field lacks `injectAs`, and the platform sends those calls no secret (`callConnectionFor`). The probe and a whole-connection sweep keep the credential, since they serve no scope. Connectors defined as before are unchanged.
- 7ada012: A vertical-defined connector's secret field may declare `injectAs` (a bearer token, or the value alone in one named header): how the platform would inject it into an app's request that names it by reference (Track D). `injectionSchemeOf` reads it; a push refuses `injectAs` on a field that is not secret. The credential resolver now answers the scheme a field declares and refuses a field that declares none.
- a656ccd: `resolveInjectedCredential`: the resolver credential injection in the egress worker asks (Track D). It opens only the caller's own connection of a vertical-defined connector its running version declares, and answers the value with the field's D-81 binding and injection scheme, or a refusal that names no value. Nothing calls it unless the control plane's resolver switch is on. A credential value with a leading or trailing space, which a header would trim, is refused rather than sent changed.
- 3804b30: D-81: a serve can refuse a version whose vertical-defined connector holds a secret field naming no host, pushed before a push refused one. With `unboundCredentialServe: 'refuse'` (the control plane's `UNBOUND_CREDENTIAL_SERVE=refuse`), a promote refuses it before anything moves, its in-place upload refuses it again, and so does an environment's serve, each a `conflict` with reason `credential_unbound` naming every connector and field. Off by default: such a version is served as before. New exports `unboundCredentialRefusal` and `CREDENTIAL_UNBOUND_REASON`.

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

- 1b03c43: `environment rm --delete-data` now also deletes the script the environment served from, once its preview is reaped, and only past one guard: an environment script's own name, no scope or copy still on it, and nothing stranded. A script the guard keeps is named with the reason (`scriptKept`).
- e3a6b75: A listed app's named environment serves a newer major from a fresh script of its own, as production does: its data moves there once and the script it left keeps a rollback snapshot, and is deleted at a later serve once that snapshot has expired. A private app's environment still serves every version on its one script.
- 3cfd5e1: The receiving app's broker applies the delivery policy each relayed import declares: a relayed event goes into its store under a subscription per import (attempts, backoff, order per key and dead letter), an undeclared one under the platform's policy, and the uploader writes each version's imports as `SUBSTRAT_BROKER_IMPORTS`. A relayed event carries its ordering key.
- 53795e9: A queued peer call (`peer-invoke`) reads as one of three answers, `commandAnswer`, through `peerInvokeAnswerOf`: accepted with its request id while queued, done with the target's result, or refused with a taxonomy code. The drain journals a code for every peer refusal, and a refusal at the target's door settles at once instead of being retried.
- b5b3fdf: A version's capability record can hold the SHA-256 digests of per-deployment values for its legacy checks (`perDeployment`, Q10, #3374 decision (c)), minted with `mintDeploymentCredential` and digested with `deploymentCredentialDigest` from `@substrat-run/contracts/wire-auth`. The control plane accepts such a value on its up-call routes only for a scope the holding script serves. The fleet walk carries the digests and refuses to withdraw the lists of a script that holds them, and the readiness report stops naming that script's up-calls. A capability-record read takes `deploymentRef`, and `perDeployment: true` for only the records holding values. A person delivers the values with the staff re-wrap, `POST /verticals/:slug/rewrap`: a dry run by default, and applying it needs `versionRewrap: 'on'`. It serves a never-rebuilt version again in place with values minted for its serving script (`VerticalBundle.ownLegacyValues`, which the WfP uploader puts under its `legacyCredentialNames`). The readiness report's standing per-deployment blocker is gone, since each script is now named by its own up-calls.
- edebe33: A version can carry a retirement date (`VerticalVersion.retiresAt`) for a version that holds back the retirement of the platform's shared credentials (#3374 decision (c), K-58 step 7). Staff set it with `HostAdmin.setVersionRetirement`, or `POST /verticals/:slug/versions/:id/retirement` while the control plane's `versionRetirement` is `on` (off by default). It must be at least 90 days out, it is never moved earlier, and each change is audited. The date is shown on the owner's version list and in the release notice of every install that runs the version (`retirement`). Nothing happens at the date.
- bfd7658: RFC wire-signing Q5: the streamed attachment upload is signed with a stream marker (`substrat-wire-stream/1:<length>:<sha256 of the metadata header>`) that the platform entry verifies without reading the body, and the control plane checks the stored sha256 against the one it hashed while sending, removing a mismatched attachment through the new `POST /internal/connector-attachment-discard` and recording an ops failure. `WIRE_UNSIGNED_ROUTES` is now empty, and the readiness report blocks `signed-only` on every script whose entry cannot verify a marker (`streamMarker` on the capability record).
- 3b08edb: K-66: the control plane signs envelope version 2 (the actor `platform`) behind its own `WIRE_SIGN_VERSION`, refusing a call it cannot sign that way; and a deployment can refuse version 1 (`SUBSTRAT_WIRE_ENVELOPE_MIN`, refused as `version`), given by uploads and the fleet walk only while the control plane's `WIRE_ENVELOPE_MIN` is `2`, and recorded as `envelopeMin` on the capability record so the walk and the readiness report see it change. Both are off by default.

### Patch Changes

- b1b81e4: A store driver's first rollout, and one after a deploy changed its registration, now waits for a person's attestation (`store-driver rebuild --deploy-finished`) on every control plane: the `deployAttestation` option and the hosted `STORE_ROLLOUT_ATTESTATION` setting are gone, and the status read always reports the gate `enforced`. A rollback is still never held.
- 679a1a1: A vertical-defined connector's failed answer carries its HTTP status and who refused; behind `VERTICAL_CONNECTOR_FAILURE_FACTS` (off by default) the control plane settles a routed event by that status, and never takes the vertical's word that the platform refused.
- ee54a04: The router's client geo headers (`x-substrat-geo-country`, `-region`, `-continent`) are listed in `WIRE_UNSIGNED_HEADERS` as carrying no authority, so the platform entry hands each one on, in the form the router writes it, when a signed envelope alone admits a route: a vertical keeps its geo in `signed-only`. Contracts gains the `./routed-geo` subpath, which imports nothing, for bundles that must stay small.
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

### Patch Changes

- a6f0dff: A push that asks for an answer at once (`substrat push --async-build`) with submitted source over 8 MiB of base64 (`ACCEPTED_SOURCE_BYTES_MAX`) is built while its client waits, as the deploy route already does when it cannot accept, instead of failing with a 502 when the builder could not keep the snapshot. The staff route `POST /verticals/:slug/builds` refuses such a snapshot with a 413.
- df6a191: An app that takes its people from another app of the team (K-63) no longer shows an unclaimed owner seat and a "Get claim link" button that could only be refused. The owner seat the control plane relays carries `peopleFrom`, the app its people come from, read off the running version's `people` declaration, and the dashboard's Owner seat card says so and offers no claim link.
- Updated dependencies [df6a191]
- Updated dependencies [dbb7b4f]
  - @substrat-run/contracts@0.237.0
  - @substrat-run/kernel@0.244.0

## 0.243.0

### Minor Changes

- 895ab40: `GET /store-drivers/:driver` reports where the first-rollout attestation gate stands for the driver's next rollout (`deployAttestation`), judged by the same function the gate uses, whether or not it is enforced; `substrat store-driver status` prints it as one line.

### Patch Changes

- Updated dependencies [a32f2d7]
- Updated dependencies [e15f2ae]
- Updated dependencies [895ab40]
  - @substrat-run/kernel@0.243.0
  - @substrat-run/contracts@0.236.0
  - @substrat-run/control-plane-client@0.14.0

## 0.242.0

### Minor Changes

- 009aec8: The served version's declared outbound hosts as a platform binding (`SUBSTRAT_OUTBOUND_HOSTS`), written beside `SUBSTRAT_VERSION_ID` on a push and every in-place serve only when a control plane opts in with `servedOutboundBinding`; contracts gains its writer and reader.
- fb6fde9: A store driver's rollout and rollback audit rows record the registration digest they were moved under (`registrationDigest` on `beginStoreDriverRollout` and `finishStoreDriverRollout`). With the first-rollout attestation gate on, a rollout is judged again after a deploy changes the driver's isolation basis, and needs an attestation written after the last good rollout.
- 07bb24f: A store driver's first rollout can wait on a person's attestation that the deploy registering it has finished (`storeReleases.deployAttestation: 'enforce'`, off by default). The attestation is `store-driver rebuild --deploy-finished`, whose audit row now records the digest of the registration it was made under (`storeDriverRegistrationDigest`, `findStoreDriverDeployAttestation`).

### Patch Changes

- b1b1bce: control-plane-api: an upload carrying the pass box prepares each pinned runtime image for the Containers runtime first, and fails the push with Cloudflare's reason when it cannot.
  adapter-cloudflare: the supplied pass box fails a pass whose container stops before it reaches its door, or has not reached it within two minutes, naming why, instead of leaving it to wait out its lease.
- 5928fc6: The egress gate, packaged for no upload yet: contracts gains zero-import `./egress-gate` and `./outbound-match` subpaths (`matchesOutboundHost` moved unchanged into a module that imports nothing, still re-exported where it was), the gate imports through it, and the platform entry emitter builds it into a self-contained module that exports `defineEgressGate` alone.
- 6c8586b: A keyed connector's failed dispatch, probe or bind answer is rethrown as `ConnectorCallFailed`, keeping its status, origin and code for the drain.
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
  - @substrat-run/contracts@0.235.0
  - @substrat-run/kernel@0.242.0

## 0.241.0

### Minor Changes

- 6330a09: The reconcile parity read splits the batched pass's receipts by why it wrote them (K-69, #3540). Each version row of `GET /verticals/:slug/reconcile-parity` carries `passReceiptKinds`: the installs whose pass receipt was a first receipt, a follow-up, behind on a receipt, or unjudged, each judged from the admin-log row before it on the install, with at most 200 such reads a reading. For the app left to the wake, only `behind` is work the wake owns. The kernel exports `SWITCH_ACTIONS`.
- 8ecf4d2: Under a copy selector, the scheduled pass hands a selected tenant's due copies to its alarm and leaves them to it. `sweepScopeScriptCopies` and `retryScopeScriptCopies` take an optional `skip`.
- fe47c84: A trace can carry the broker's delivery events from the lake as an optional source (`sources.deliveries`), off unless the control plane passes `traceDeliveries: 'lake'`.

### Patch Changes

- dbb0db4: `connectorCallFailureOf` reads a connector's caught error as the drain does (status, who refused, code), and a failed call answer may carry the permission key a platform refusal names, which `ConnectorCallFailed` keeps for the attribution.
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

### Minor Changes

- 5a824ef: Add a staff-only `GET /verticals/:slug/versions/:id/connectors`: what one version's stored manifest declares about vertical-defined connectors (none, the rows, or unreadable), read the way the connector proxy reads it.

### Patch Changes

- @substrat-run/kernel@0.240.0

## 0.239.0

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
- 5df48d4: Give a selected Auth Server deployment a live mail broker behind an off-by-default control-plane setting. The broker reads mail intent status and kicks the existing sender through a service binding. Addresses and sign-in material stay in the issuer's journal.
- c6dc32b: The platform sweep's provision-reconcile phase can leave one app's installs to their own on-wake asks (`provisionReconcileWakeOnly`, reported as `leftToWake`). It is off by default. Installs with no receipt yet and installs behind only on their follow-up stay in the phase. `reconcileWakeOnlyOf` reads the control plane's `PROVISION_RECONCILE_WAKE_ONLY`, and ignores it while the wake handler is switched off.

### Patch Changes

- 394123b: Compare a requested scope on its own serving deployment. A broker comparison with a single message identifies that message so the operator can verify the exact event behind its latency.
- 3250e8a: Let the control plane and router send store envelope v2 with their signed `platform` and `app` actors for an exact rebuilt store script. `STORE_PLATFORM_ENVELOPE_V2_SCRIPT` and `STORE_CALLER_ENVELOPE_V2_SCRIPT` are independent opt-ins. All scripts use v1 by default.
- eb876b3: Report all provisioning reconcile receipt paths observed per version. A later wake receipt no longer hides evidence that the reserve pass also wrote a receipt during the pilot window.
- c08b4b2: Allow a tenant-alarm copy cleanup probe for one explicit `tenantId:scopeId` pair. Both expired claims and eligible retries stay in that scope. The reserve pass continues to cover all scopes and can finish the selected copy after rollback.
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

### Patch Changes

- Updated dependencies [aa83d58]
  - @substrat-run/contracts@0.230.0
  - @substrat-run/kernel@0.236.0

## 0.235.0

### Minor Changes

- 82f1d4c: A named environment given connections of its own can send its queued mail through a mail connection its own scope owns, never through the tenant's and never as the platform. Off by default: the control plane lets such mail through only with `ENVIRONMENT_OWN_MAIL` set to `on` (#3530 step 6).
- 8b9ef34: A named environment's queued peer call (`peer-invoke`) can reach the same environment of the app it calls, placed through the router so the target runs as no install, and never production's install in its place. Off by default: the control plane lets it through only with `ENVIRONMENT_QUEUED_PEER_CALLS` set to `on` and its `PEER_CALLS` binding present (#3530 step 5).
- 560f4b5: A vertical that serves its scopes through the supervisor (`substrat.entry.scopes: "supervised"`) can
  now be pushed to a control plane that says it ships the scope facet: `substrat push` carries the
  facet as a Text module, and the upload binds the Worker Loader that loads it. No control plane says
  so yet, so such a push is still refused everywhere, as before.
- b1c3a12: Keep the evidence the reserve's retirement waits on (K-69's safety net, #3540). The tenant due index object now keeps 90 days of what the scheduled pass's coverage readings and the nudge reported (`record`, `evidence`; `coverageEvidence` and `nudgeEvidence` turn a report into a record): a tally per UTC day and source, and the tenants each named, up to 100 a day per source. With `TENANT_DUE_INDEX_NOTES=on` (off by default) the control plane records each reading beside its log line, and staff read the range at `GET /tenant-due/evidence?since=&until=` (the staff client's `readTenantDueEvidence`), which answers 501 where no index is bound. It records and reads only; the reserve pass is unchanged.

### Patch Changes

- 3c6fc24: A connector whose every field is optional can now be connected with them all left empty, instead of
  being refused as an empty secret. The Connect form no longer shows "(optional)" twice when a field's
  label already says it.
- cfa16a2: Record whether a broker kick or the ordinary drain settled a recorded `model-usage` intent in
  broker-live mode, and count it in the staff delivery-readiness read.
- 12c73be: Record whether a broker kick or the ordinary drain settled a delivered `peer-invoke` intent in
  broker-live mode, and count it in the staff delivery-readiness read.
- a43a42e: Record whether a broker kick or the ordinary drain settled a `provision-sibling`, `provision-child`,
  `archive-scope`, `provision-tenant` or `set-entitlements` intent in broker-live mode, and count them
  in the staff delivery-readiness read.
- 150380b: Record whether a broker kick or the ordinary drain applied a `connection-bind`, `connection-unbind`,
  `connect-link-revoke` or `mail-in-address` intent in broker-live mode, and count them in the staff
  delivery-readiness read.
- 9daa2a1: Record whether a broker kick or the ordinary drain settled a sent `send-email` intent or a landed
  `sweep-runs` intent in broker-live mode, and count both in the staff delivery-readiness read.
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

- 9d4ab70: `snapshotStoreJobs` also takes a predicate over a scope's tenant and app, and `snapshotStoreJobStarts` builds one from exact `<tenant id>:<vertical slug>` pairs (`SNAPSHOT_STORE_JOBS`, #2854); a malformed value admits nothing. The option now decides starts only: wherever `storeMoveJobs` is, a snapshot job already started is continued, finished and read whatever the option says later.
- 2c93a91: control-plane-api: `firstPartyPassReturnDoor` opens a connection once for a pass and makes one contract `reconcile` call per record over it. connector-stripe: the sweep re-reads each outstanding checkout as one `reconcile` call for the scope its row names (`runStripeCall` serves it with the ledger and that scope's door handed beside it, `stripeReturnCalls`, `stripeSweepPass`); an unpinned key's account is still asked at most once a pass. control-plane: Stripe's sweep is made over the contract (#3377).

### Patch Changes

- e047994: A subject erasure of an install on an earlier major refuses its claim when a release into that major lands before the key is destroyed, as a promote of the newest major already did.
- Updated dependencies [e047994]
- Updated dependencies [771d729]
  - @substrat-run/kernel@0.234.0
  - @substrat-run/contracts@0.228.0

## 0.233.0

### Minor Changes

- 511792a: Add a staff-only, read-only `GET /tenants/:tenantId/scopes/:scopeId/snapshots/:snapshotId/status` for a snapshot handed to a store job (`snapshotStoreJobs`, #2854): it answers `copying`, `staged`, `finished`, `failed` or `unknown` from the job record, the fork's row and its copy ledger, and changes none of them.

### Patch Changes

- 5b1872a: Record whether a broker kick or the ordinary drain settled a successful connector intent in
  broker-live mode.
- 2358fc2: A push whose container application the Cloudflare API refuses (401/403) now says the control plane's token lacks Account → Containers → Edit, still with the status and the response body.
  - @substrat-run/kernel@0.233.0

## 0.232.0

### Minor Changes

- 1548ea9: Add a read-only install preflight (`GET /tenants/:tenantId/install-preflight?vertical=`): the apps the version an install would bind names in `calls` and `people.master`, and the tenant's live installs of each.
- 2590234: control-plane-api: `sweepFirstPartyScopes` sweeps every bound scope of a first-party connection with one contract `sweep` call each, through a door the caller builds (`sweepFirstPartyScopeThrough`), and a scoped sweep is handed the unrecorded egress and the use recorder beside the call. control-plane: Microsoft 365's channel-folder sweep is those calls, carrying the deployment's sign-in and Graph hosts in each call rather than having them handed beside it (#3377).
- 7751124: A snapshot whose stores take more than one request can go on in a store job, behind `snapshotStoreJobs` (off by default): the fork stays unrouted with its stores staged until the call naming it finishes it (#2854).

### Patch Changes

- bf5d912: Keep young broker-live intents with the broker even when the scope wake has yet to ask for a drain. The scope-wake backstop still applies outside the broker window, and both holds yield before the pending queue fills.
- Updated dependencies [918f7dc]
  - @substrat-run/kernel@0.232.0

## 0.231.0

### Minor Changes

- 0e2b219: Allow the control plane to grant the broker delivery-event stream to specific apps using exact registry app IDs. The upload applies the same selection to version scripts and serving scripts. Invalid selections refuse the binding.
- ffa77fb: A named environment's scope can be reconciled as soon as its own connection is stored, so a hosted scope seals to its own Scrive account's key without a `substrat scope provision` (`reconcileEnvironmentOwnScope`; the relay's `onUpserted` now names the owning scope). The control plane runs it behind `ENVIRONMENT_OWN_CONNECTION_RECONCILE`, off by default.

### Patch Changes

- 4b04443: The uploader can bind the delivery broker's delivery-events stream on every pushed app (#3472), behind the control plane's `BROKER_DELIVERY_LAKE_STREAM`, which is unset by default. The setting names the stream as `<stream id>@<schema identity>`. The uploader binds the stream only when that identity matches the schema the build ships (`brokerDeliveryLakeReadiness`, `BROKER_DELIVERY_STREAM_SCHEMA_ID`), so a stream made from an older schema binds nothing. A broker whose binding is absent or not a stream records none of its delivery events, as before.
- 58a718d: A container pass can run on `node24-ffmpeg`: its image is pushed to the platform account's registry and pinned by digest.
- 0bb7447: Record which path settled a provision-reconcile intent during broker-live. The optional receipt field distinguishes a broker kick from the ordinary drain and preserves the reconciliation outcome.
- 90fcad2: `wireVersion2Preflight` folds every page of one wire readiness walk into a fail-closed recommendation for the router signing `substrat-wire/2`. It holds on a missing or unreadable page, a moved or unknown confirming walk, and any v1-only, unknown or unconfirmed record.
- Updated dependencies [4b04443]
- Updated dependencies [0bb7447]
  - @substrat-run/kernel@0.231.0
  - @substrat-run/contracts@0.227.0

## 0.230.0

### Minor Changes

- 466355b: A version records `bundleDigest` (never accepted from a publish request: hosts store `storedVersionInput`), the sha256 the control plane takes of the module bytes it receives at a push, before it uploads them. A staff admission records the digest it vouched for, and every upload from a version's archive script re-hashes the bytes it reads back and logs what it found. With `bundleAdmission: 'enforce'` (off by default) an upload of other bytes is refused, and so is a listed app's version pushed before the digest, at admission, promote and listing (#3612).
- 757a159: Container passes (D-85): a job declared in `substrat.jobs` with `placement: "container"` runs its passes in a platform-supplied container on a curated runtime. `substrat push` bundles each pass into the release, and the upload adds the pass box that starts the container and serves the pass its run, steps, files and end through the app's own scope host. A job may declare `publicRead` (D-86): GET and HEAD to public hosts with no credentials, capped and logged. `PERMISSIONS.md` renders each job's system grant beside the schedules'.
- 3722dcf: A platform build can be reported to GitHub as check runs (#2957): one per stage (`substrat/build`, and `substrat/typecheck` and `substrat/test` once the project's own script ran), mapped from the build's record and written through the team's GitHub connection at `POST /source/github-check-runs` as an upsert keyed by build and stage. Summaries are the platform's own sentences; what a build printed reaches a check only on a private repository. Behind the builder's `GITHUB_CHECK_RUNS` switch, off by default, for accepted builds of a pinned revision of a GitHub project.
- 82d72a7: A held backup restores into another scope of the same tenant with `{ "sourceScopeId" }`, so a reaped or fenced scope's backup of any size has a way back (D-69, #2854); the fenced-store refusal names that route.
- b8db919: contracts: a first-party `sweep-connection` call may carry the deployment's `config` (#3377).
  control-plane-api: `sweepFirstPartyConnection` makes `sweep-connection` contract calls, the bindings, their state and the configuration in the call (#3377).
  connector-planima: `runPlanimaCall` serves `sweep-connection`, reading the provider host from the call's `config`; the kernel and contracts peer floor is now 0.217.0 (#3377).
- 3dfbdc0: Staff can read how the on-wake provision reconcile compares with the batched pass, one row per version (K-69, #3540). `GET /verticals/:slug/reconcile-parity?since=<promote>` (`readReconcileParity`, the staff client's `readReconcileParity`) counts each version's installs settled and still pending, and the receipts written in the window by the path that wrote them, under the version each receipt names. It reads the existing scope rows and admin-log receipts and wakes nothing. `PLATFORM_SWEEP_ACTOR` names the sweep's actor beside `RECONCILE_ON_WAKE_ACTOR`. The batched phase and its default are unchanged.
- 01011ce: The wire readiness report lists what blocks the signers sending `substrat-wire/2` (`blockers.version2`): each script whose entry verifies version 1 only, and every unknown or unconfirmed record.

### Patch Changes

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

- c5e1e81: A push to a named environment that has never served from a script of its own (`preview create --tag <name>`) is now judged by the migration and permission checkpoints against the version its preview serves, before anything is copied (D-83). Answer a refusal with `--version-id <id> --ack-permissions --ack-migrations --review <token>`, which binds the version already pushed. The acknowledgement is recorded with that environment's bind alone. Production and ordinary previews are unchanged.
- 7973d74: A module declares its jobs (`ModuleRegistration.jobs`: definition version, start key, payload schema), and an operation starts or joins a run with `ctx.jobs.start` inside its own transaction (D-85). A run records the definition version it started in. A declared run with no handler fails on its record rather than staying due. On a Durable Object scope with `SUBSTRAT_PURGE_DUE=event` on, once the sweeper's pass has handed the scope its due work, the scope's own due alarm drives declared runs; with the switch off the sweeper's pass drives them, as it does every job run. `jobStartContractSuite` holds both hosts to the start and the drive through `runDueJobs`; the alarm wiring is held by adapter-cloudflare's workerd alarm tests.
- c5172a4: The connector call contract has a `reconcile` role: one of a connector's own records read against the provider and landed in the one scope that record names, scoped like a sweep (#3377). Scrive's return path (the sweep, the callback, an explicit reconcile) is now such calls, one per dispatch ledger row: the connector is handed a `ScriveReturnDoor` (its ledger and the platform's `reconcile`) and no opener, and `runScriveCall` serves `reconcile` with the ledger and that scope's doors handed beside it. `firstPartyReturnDoor` in `@substrat-run/control-plane-api` opens the connection where the row says and refuses one it cannot open before the provider is asked; `scriveReturnCalls` is what it serves Scrive through. `reconcileScriveDispatch(door, instanceId)`, `sweepScriveReconciliations(door)` and `handleScriveCallback(door, ref)` no longer take `{ baseUrl }`: the call carries it. A vertical-defined connector refuses a `reconcile` call. What a signer, a sweep and a callback see is unchanged.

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

### Patch Changes

- Updated dependencies [2234c6e]
  - @substrat-run/kernel@0.228.0

## 0.227.0

### Minor Changes

- 8803a2e: A repository connected with the dashboard's one-click CI setup becomes the vertical's project repository when the vertical has none, with the branch and directory it was set up with, so a pinned revision build fetches from it (#2953). The control plane reads and sets it at `/tenants/:tenantId/verticals/:slug/repository`, held to the tenant's own verticals; an existing project is kept as it is, and the setup says which repository it builds from.

### Patch Changes

- daa7b33: An accepted build that stopped before the builder answered (#2931), whether the builder's agent rejected or a write inside it threw, now keeps the runtime's error on a row only staff read, as a waited-for build already did. The caller still gets a 502 with a sentence that names the build's id and says neither that the build was accepted nor that it was not. Nothing marks a record for it, so a build that was stored is still started and restarted by its alarm.
- Updated dependencies [9fb1665]
- Updated dependencies [8803a2e]
- Updated dependencies [f35dee5]
  - @substrat-run/contracts@0.224.0
  - @substrat-run/kernel@0.227.0

## 0.226.0

### Minor Changes

- 4672ad5: A key granted after an install was provisioned now reaches the install's scope when the vertical keeps no owner of record. The reconcile that the sweep and `substrat scope provision` run for such a vertical refreshes the scope's entitlements, but only where the scope already enforces them. A scope's health answer now carries the keys projected into it. `substrat scope status` lists them next to the workspace's keys and names any difference, and `substrat entitlements grant` and `revoke` say how to apply the change to running installs (#3721).
- 74f641d: A prod promote of a release that changes which entitlement key its installs grant (one key dropped, another added) is now refused while a workspace it would move holds only the old key, because every operation of that workspace's installs would answer `not_found` afterwards. The refusal names the `substrat entitlements grant` that clears each workspace the caller may see. `acknowledge.entitlementChange` (`substrat promote --ack-entitlement-change`) promotes anyway (#3721).
- 21c6884: `substrat push --async-build` (or `SUBSTRAT_ASYNC_BUILD=1`) has the platform accept the build and answer at once, then follows it to its version and prints what a waited-for push prints (#2951). `POST /verticals/:slug/deploy` accepts the build when its client sends `Prefer: respond-async`, after the same pin and ownership checks, and answers 202 with where to follow it: `GET /verticals/:slug/deploy/:buildId`, readable by the workspace that pushed it. A control plane that cannot accept ignores the preference and builds while the client waits. The builder keeps the release's data-loss check and warnings on an accepted build's record. Without the flag, `substrat push` is unchanged.
- 58f3b63: Stripe binds over the one connector call contract: `runStripeCall` serves the `bind` role, which admits no options and calls nothing, and `bindStripeScope`, `unbindStripeScope` and `StripeBindingDoor` are gone. `keyedInspection` gains `bind`, which refuses a missing landing key before the connection is opened, opens it by the account it is keyed on, makes the call and keeps the binding where `keyedBindings` keeps it. A Stripe binding keeps its key and shape.

### Patch Changes

- Updated dependencies [ac7d2b2]
- Updated dependencies [4672ad5]
- Updated dependencies [74f641d]
- Updated dependencies [21c6884]
- Updated dependencies [ded5691]
- Updated dependencies [2bb922f]
  - @substrat-run/contracts@0.223.0
  - @substrat-run/control-plane-client@0.13.0
  - @substrat-run/kernel@0.226.0

## 0.225.0

### Minor Changes

- 1641e0e: An accepted source build can now be of submitted source, not only a pinned revision (#2951). `POST /verticals/:slug/builds` (staff) takes a snapshot, and the builder keeps it in its agent's storage before it answers, so every start of the build, a restart after a reset included, stages the same tree, and the release is published as an accepted revision's is. The snapshot is dropped once the build has built, failed or been given up. `POST /verticals/:slug/deploy` and `substrat push` are unchanged.
- 14f9ebf: An app installed from the dashboard reserves its owner seat for the installer's verified address, so their first sign-in claims it however long after install it comes; a vertical that cannot reserve keeps the first-sign-in window.
- 4679062: The router records the size of each response it serves when it can tell without reading the body (a `Content-Length`, a range answer's `Content-Range` span, or 0 for a response with no body), and counts the rest as unknown. `ROUTER_REQUEST_POINT` gains `responseBytes` and `responseSize`, with the codes in `RESPONSE_SIZE`; datapoints written before read as unrecorded. The tenant metrics read returns `responseBytes`, `sizedRequests` and `unsizedRequests`, and an app's traffic table in the dashboard shows the bytes served beside its requests, with the count of unknown size beneath.

### Patch Changes

- 1b5e68b: A role refused because a seat stored before holders were recorded (#2480) blocks it now says why the platform will not decide that seat's holder, and offers only the remedies that fit. A restore, including a preview's fork, names the scope its data came from as the one holding the seat, and a promote's refusal names the scope it quotes (#3721).
- Updated dependencies [1641e0e]
- Updated dependencies [1b5e68b]
- Updated dependencies [4679062]
  - @substrat-run/contracts@0.222.0
  - @substrat-run/kernel@0.225.0

## 0.224.0

### Minor Changes

- 1bbc33e: An accepted source build's release is now published (#2951). The builder keeps the release once it has built and hands it to the control plane, which publishes it through the same checks, upload and admission as `POST /verticals/:slug/deploy` and meters the build's minutes. A hand-over that gets no answer is tried again from the kept release, five times at most, without building again, and a repeat is answered with the version the first one published. The build record names the version and its admission in a new optional `published` field (`sourceBuildPublished`). `substrat push` is unchanged.
- 72ae27c: A source build of a pinned revision can run without a client holding the request (#2951). The builder accepts it, answers its id at once, and runs it from its agent's alarm through to an outcome on the build record it already keeps; a reset of the agent starts it again (three starts at most), and a build that waited out its vertical's queue is queued again rather than failed. `SourceBuildService.accept` is the control plane's side, and staff accept one with `POST /verticals/:slug/builds`. An accepted build's release is not yet kept or published, and `substrat push` is unchanged.
- b6b62e1: The staff broker shadow comparison takes an optional `scopeId` and a lower commit-time bound `since`, applied on both sides before their limits and named back in the answer's `filter`; a deployment that answers without the filters it was asked for is refused (501) rather than shown as filtered (#3684).
- b38a31b: A first-party connector's `sweep` call may carry the deployment's configuration (`config`), as its probes and its dispatch already may (#3377). Fortnox's poll of one scope on request is now one such call: `runFortnoxCall` serves `sweep` in process, reading its provider hosts and consent set from the call's `config` (`fortnoxCallConfig` builds it), and `sweepFirstPartyScope` opens the connection where the scope's binding says and makes the call. What a poll answers is unchanged.
- a7b79c7: The Auth Server's mail journal is compared with its delivery broker in shadow (#3695): the drain's pending read tells a deployment its broker mode (`listPlatformRequests` takes it), the issuer hands each new mail intent to its broker with ids and times only, and its deployment answers the staff comparison at `/internal/delivery-comparison`. `@substrat-run/adapter-cloudflare/delivery-broker` exports the broker class on its own, for a deployment that runs no scope object.
- c860c25: An install of a listed app is told about the update it was given within the major its script serves, with K-33's badge and the date it landed, after its version pointer has caught up too (K-65, #3539). A release into an earlier major records the version it replaced and when (`released` on its `earlier_majors` entry); the newest major's update is the `prod` move onto what its script runs. `GET …/scopes/:scopeId/release-notice` answers `update.at`, the kernel exports `releaseNoticeVersionIds`, and the dashboard's notice names the date. No update from another major, none from before the install was created, and nothing for the installer to approve.

### Patch Changes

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

- 289cd2f: A connector call's failed answer (`connectorCallResponse`, `ok: false`) may carry the failure's HTTP `status`, its `origin` (who refused, #841) and, for the platform's own refusal, its taxonomy `code` — all optional, so an answer without them reads as before. `ConnectorCallFailed` in `@substrat-run/control-plane-api` rebuilds such an answer as the error the drain reads, and `attributeFailure` takes the origin it carries at its word. Bolagsverket answers its failures this way instead of having its throw handed back in process, and its dispatch settles as it did (#3377).
- 1cd4897: A named environment given connections of its own (D-83, #3530 step 6) now has WooCommerce's write-back sent through its own store connection: `connectorDispatchHandler` takes an `ownConnector`, the dispatch held to the drained scope's own connection, and `keyedDispatch` takes `{ own: true }`, which refuses a request naming the tenant's connection. A first-party provider without one stays inert in every environment, and a dispatch handler handed such an event regardless refuses it (`ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL`) rather than using the tenant's connection. An install's dispatch does not change.
- 0092dbe: A named environment given connections of its own (D-83, #3530 step 6) now sends Scrive's signing requests through a Scrive account of its own, and never the tenant's, which is production's. `ConnectorContext.connection(provider, { own: true })` opens the delivering scope's own connection alone, and `deliveryConnectionOf` and the control plane's Scrive dispatch take the same option. `HostAdmin.connectionSealingKeys` takes the scope the keys are for, and such an environment's scope seals to its own connection of a provider in place of the tenant's (`sealingKeysForReach`), on the pure host's `sealToConnection` and on every projection a hosted scope is handed. The upsert relay stores a Scrive account as the environment's scope's own (`scopeOwned.environmentOwnable`) and still refuses one for an install's scope. `environmentOwnableConnectionDoor` opens Scrive's sweep and callback through the scope the ledger names while it may make effects, and Scrive's door passes that scope (`open({ scopeId })`). An install's sealing, dispatch, sweep and callback do not change.
- 1c6cc6c: A sibling beside the home scope of an app that declares scope types is refused (K-64, #2993). `ProvisionScopeInput.sibling` marks a scope another scope of the app asked for beside itself (`provision-sibling`, `POST /tenants/:tenantId/scopes`). For an app with declared types, by the host's own declaration or, on a module-less coordinator, its deployed version's, such a sibling is a second home scope, and both hosts refuse it in the directory write's own unit as they refuse a second install: `conflict` with reason `sibling_of_home` (`SIBLING_OF_HOME_REASON`). A new scope there is a child of the home scope (`provision-child`). The drain settles the refusal `failed` at once, and the scopes route answers it as a 409. An app that declares no types provisions its siblings as before.
- caee39f: Let a tenant's alarm heal a platform hostname left off `active`, behind `HOSTNAME_HEAL_OWNER=tenant` (off by default, and apart from `HOSTNAME_OWNER`). A status write that leaves one off `active` makes the heal due on the tenant's object, and the scheduled pass's hostname reconcile only hands over the platform hostnames it finds owed one.

### Patch Changes

- b7d9e1c: The delivery broker's dataset setting is judged before either half takes it (#3628): `brokerDatasetReadiness` refuses a name that is not a dataset identifier or that another writer's dataset already uses, the control plane then neither binds nor reads it, and a trace's broker source says why. `pnpm lint:broker-dataset` holds `BROKER_ANALYTICS_DATASET` in `wrangler.jsonc` to the same rule in CI.
- 1c8d85c: A release into an earlier major of a listed app now runs the promote's store backfill against that major (K-65, #3539). It reads the declaration of the version that major's script runs, mints a newly declared tenant store or bucket for the tenants installed on that script, attaches the bindings there, and reports it in the promote answer's `storeBackfill`. An install on another major is not minted a store its version does not declare. A scope's `/health` and its re-provision now judge an install by the major its script serves, so `substrat scope provision` mints a store that major declares, attaches it to that major's script and hands its handle to the reconcile. A promote on the newest major is unchanged.
- Updated dependencies [5d5f3ed]
- Updated dependencies [289cd2f]
- Updated dependencies [1aa89fd]
- Updated dependencies [0092dbe]
- Updated dependencies [1c6cc6c]
  - @substrat-run/contracts@0.220.0
  - @substrat-run/kernel@0.223.0

## 0.222.0

### Minor Changes

- 4f793a4: The delivery broker's points reach a trace (#3628): the uploader binds the broker's Analytics Engine dataset on every pushed app (`brokerTelemetryDataset`), the control plane takes one setting, `BROKER_ANALYTICS_DATASET`, for both the binding and the trace read, and a trace reads broker points only from the tenant's own apps.
- 06cf84b: D-81 for the first-party connectors (#3640): `credentialBoundFetch` can observe instead of refusing (`enforce: false`, `onViolation`), sending every request as it would be sent without it. The control plane holds every `fetch` it hands a first-party connector beside a connection's credential to that connector's declared hosts, observing by default and refusing for the providers named in `CREDENTIAL_BINDING_ENFORCE`. A connection's credential hosts are a read (`GET /tenants/:tenantId/connections/:id/credential-hosts`, `connectionCredentialHosts`) the console shows on an opened connection, and `GET /connectors/unbound-credentials` names the running versions whose vertical-defined connectors bind a secret to no host.
- f8dc58a: An erasure at the app a tenant's people come from reaches every app that takes its people from it (K-63). The control plane's subject erasure asks each dependent's door (`/internal/people/erase`, which `workerDoor({ people })` serves, and `devPeople().erase` locally) to remove the person's login and seat rows, the roles seated for them and their logins' links. The receipt's new `dependents` names each one and its outcome; one that does not answer is `outstanding`, kept by the platform and asked again by the scheduled pass until it answers, and never reported as erased before then.
- 7bea491: An earlier major of a listed app takes additive releases on its own script (K-65, #3539). The promote names the major (`earlierMajor`, `substrat promote --earlier-major <N>`), and the version's label must be in it. Every gate is judged against the version that major's script runs, in place of prod's: the ranking within the major, the strand gate and the scope types over the installs on that script, the review binding, both checkpoints and the export breaks. The release moves neither `prod` nor the newest major. The control plane uploads it onto that major's script in place, and records it on that major's entry alone, compare-and-set on what the release read. A release into an earlier major that does not name it is still refused with `earlier_major_release`, and its refusal now says how to name it.
  Kernel: `HostAdmin.promoteVersion`'s `earlierMajor`, `setVerticalServing`'s `earlierMajor`, `earlierMajorReleaseTarget`, `releasedEarlierMajorJson`. Control-plane client: `promoteChannel`'s `earlierMajor`, `PromoteResult.earlierMajor`.
- cf0db46: A delivery broker per (tenant, app, environment) (D-83, #3639). The scope of a named environment given connections of its own hands its messages off to that environment's broker, never production's, and every other preview or fork still hands off nothing. Production's broker keeps its name, `<tenant>/<app>`, and what it stores, with no step by anyone. Subject erasure reaches the environment's broker, and the dead-letter view, the delivery comparison, the shipped counts and the broker's telemetry name the environment, production when none is named.
- 232fb4b: A serve into a named environment is judged by the migration and permission checkpoints against the version that environment serves, not production's (D-83). A change to either is refused until it is acknowledged for that serve (`substrat environment serve <name> --version <id> --ack-permissions --ack-migrations --review <token>`), and the acknowledgement is recorded with that environment's serve alone: one given in another environment, or on a promote to production, never counts. A promote to production is unchanged.
- fadc634: A named environment can be given connections of its own (D-83, #3530 step 6), a provider's sandbox for instance, as a choice its owner makes per environment: `substrat environment effects <name> own-connections` (`PUT /verticals/:slug/environments/:name/effects`). Its scope may then store, bind, poll and charge through connections it owns, and a vertical-defined connector's routed event goes through them. It never uses the tenant's connections, which are production's, and every other outside effect stays off. Without the choice, or once it is taken back with `… none`, the environment causes no outside effects, as every preview. Production's connections and doors do not change.
- 06d2e26: The home scope (#3625, K-64): every (tenant, app, environment) has one, and `HostAdmin.homeScopeOf(tenant, app, environment?)` finds it without a scope id. Production's is the app's earliest live install in the tenant, so an existing install is its home scope with nothing to change; a named environment's is its own preview. An install (`install: true` on a provision, `POST /scopes` and the client, set by the dashboard's install and a manager's `provision-tenant`) is refused with `conflict` while the tenant already has the app's home scope. A new typed scope that names no parent is provisioned as a child of the home scope, and `provision-child` takes `parent: 'home'`. Nothing is moved into the home scope.
- 6430df5: Child scopes on the hosted path (#2995, K-64): the Durable Object host and the hosted directory keep a scope's parent link, a deployed vertical's scope object holds its own (`childOf` on `/internal/provision`, answered back), `getChildScope` opens there, and the control plane drains `provision-child`. Archiving a parent archives its children in one directory unit. Every control-plane reap path reaps a parent's children first, and the hosted directory refuses a parent's reap until they are. A new scope of a type other than `home` is refused without a parent, a copy excepted. `listScopes` filters by `parentScopeId`.
- b12899c: Let a tenant's alarm take a custom domain's issuance steps, behind `HOSTNAME_OWNER=tenant` (off by default). A bind or a verify that leaves a domain owed a step makes it due a minute on, the alarm polls it each quarter hour until it is active or failed, and the scheduled pass only hands over what it finds owed.
- 0b9b689: A vertical asks for a connection bind or unbind, a connect link's revoke, and a mail-in address request, rotation or revoke by writing (#3374, K-58 step 6, decision (d)(1)): `requestConnectionBind`, `requestConnectionUnbind`, `requestConnectLinkRevoke` and `requestMailInAddressChange` in `@substrat-run/kernel` write a platform intent, the control plane's drain runs the relay's own core for the scope and the person the kernel stamped (`relayWriteIntentHandlers`), and the outcome comes back as a kernel-authored event (`connection.binding-applied`/`-refused`, `connect-link.revoked`/`.revoke-refused`, `mail-in.address-applied`/`-refused`). The mail-in address never enters the journal. The relay routes stay accepted until step 7; vertical-host's deprecation notes name the replacements.
- 7c1076e: Each upload records the up-calls its bundle can make with the shared credential, and the readiness report names every version that holds the credential's withdrawal back by them.
- fdfac61: Move hosted reaps and scope-copy ledger recovery to tenant alarms behind independent settings, both off by default. The scheduled pass checks and restores missed handoffs for switched phases. Reap deadlines and copy leases are checked again before acting.
- f4e617e: A trace follows the lake's own links (#3628): beyond the events its calls emitted, the trace read follows `caused_by` through the tenant's lake, up to three rounds, so an event a consumer emitted in another of the tenant's apps is a hop even where no log line names it. An event hop carries its `eventId` and the `causedBy` it names, and the dashboard shows it under its cause. A trace older than Workers Logs keep its lines answers `expired` for the lines and the lake, instead of an empty trace.
- 7511bed: A request can be followed through its trace (#3628): `GET /observability/trace` answers every hop one W3C trace id has in a tenant, in order, with each hop's app, scope, outcome and duration and no payload: the router's request, each app's operation, a call from one app into another, the calls each made, the events it emitted (from the lake) and the delivery broker's handoff and deliveries. Each source says whether it was read, and a hop not received yet is listed with how many arrived. In the dashboard, a request in Logs offers "Follow its trace".

### Patch Changes

- fd35037: Allow dashboard tenant credentials to list environments for verticals their tenant owns.
- d7e511e: A scope runs its work due by event from its own alarm, with no scope sweeper in between (#3540). Once a pass has left that work to the alarm, the alarm runs it through the vertical's own host, the one `mountPlatformSurface` registers under the new `SCOPE_DUE_HOST_KEY`, so the host's door still holds the tenant, the lifecycle, the kill switch and the rewind hold. Until then, or when a bundle gives the scope no host, the alarm asks the sweeper, as before. The sweeper's pass stays the safety net. Behind the same switch as before (`SUBSTRAT_PURGE_DUE=event`), off by default.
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
- Updated dependencies [7c1076e]
- Updated dependencies [fdfac61]
- Updated dependencies [f4e617e]
- Updated dependencies [7511bed]
  - @substrat-run/contracts@0.219.0
  - @substrat-run/kernel@0.222.0
  - @substrat-run/control-plane-client@0.12.0

## 0.221.0

### Minor Changes

- dd87b4b: An install of a listed app moves from an earlier major to the newest one when its tenant chooses to (K-65, #3539 part 3): `POST /tenants/:tenantId/scopes/:scopeId/adopt-major` with the major chosen, open to staff and the installing tenant's credential. Before anything moves it refuses a major that is not the newest served (`major_not_newest`), a newer major whose stored migrations do not continue from those the scope applied (`major_migrations_diverge`), the apps in the tenant it would break, and a scope over the copy size. It then binds the tenant's stores on the newer script, copies the data a page at a time, takes a snapshot on the earlier script once the copy has landed, and flips the route and the version in one write; a promote, a bind or an erasure since refuses that write (`major_move_stale`) and the earlier script keeps serving the scope intact. A bind naming another major than the scope's script runs is refused (`cross_major_bind`). `GET /tenants/:tenantId/scopes/:scopeId/release-notice` tells an install what it runs, an update applied within its major with K-33's badge (`code-only` or `schema-change`), and a newer major with the date its own major ends.
  Kernel: `scriptMajorOf`, `majorMigrationsRefusal`, `crossMajorBindRefusal`, `installReleaseNoticeOf`, `MAJOR_MIGRATIONS_DIVERGE_REASON`, `CROSS_MAJOR_BIND_REASON`.
- c35d74d: Child scopes on the pure host (#2995, K-64): a `provision-child` intent writes a scope's parent link, `getChildScope` lets a parent's host code call a child as a person, archiving or reaping a parent takes its children with it, and the Durable Object host refuses a parent link until it keeps one.
- 2ede5c9: A named environment can serve from a script of its own (D-83, #3530 step 4), so it can run another version than production without its data being copied on every push. `substrat environment serve <name> --version <id>` (`POST /verticals/:slug/environments/:name/serve`) uploads the version onto the environment's own script and moves its preview's data there once; every later serve, `preview create --tag <name>` included, replaces that script in place and moves only the version. `substrat environment rm <name> --delete-data` deletes an environment with its data. Production's script, installs and channel do not change, and a command that names no environment still means production.
- 70ec2b4: A schedule may declare `due: 'event'` (#3540, K-69): the operation that creates its work writes when it is due with `ctx.scheduleDue`, every run clears that date and writes the next, and the scope's alarm runs it through the sweeper's new `runScopeDue`. Until it has run once under that form, and wherever the switch is off, its `cadence` decides as before. Behind the same switch as purges due by event (`SUBSTRAT_PURGE_DUE=event`, `purgeDue: 'event'`), off by default.
- 160b373: Scope types on the Durable Object (#2993): one `ScopeDO` class fixes a scope's type in its own storage at provision and runs on each scope only its type's modules. The hosted host records the type in the directory, `provisionScopeLocal` and `/internal/provision` take a `scopeType` (answered back once fixed), and a copy or a sibling takes its source's type. A scope's record carries `scopeType` when it is not `home`. On both hosts, a role that a vertical declares on other scope types only is refused at the scope-role doors.
- 8cfaf7c: Scope types at push and promote (#2993 part 4). The permission registry a push carries now includes the vertical's declared scope types (`registry.scopeTypes`, left out when it declares none, so no existing permission digest moves). `substrat push` and the control plane refuse types that do not hold together, a type naming a scope store `runtimeNeeds.scopeStores` does not declare, and a declared scope store no type names. A module-less coordinator judges a provision of a vertical's typed scope by the types its deployed version declares, and records the type. A promote, or an in-place serve, of a version that leaves out a type some scope of the vertical holds is refused, whatever is acknowledged. The permission diff lists each scope type that changed, and `substrat promote` names the scope types each migration runs on.

### Patch Changes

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
- eca063b: A connector call role for a whole connection (`sweep-connection`, #3376): a vertical-defined connector may define `sweepConnection`, which reads the provider once for every bound scope and answers what each scope lands; the platform lands it in each scope's own deployment. Used only when each connection is swept from its own alarm (`CONNECTOR_SWEEP_OWNER=connection`, off by default).
- 5a7c352: A provider consent round started from an app is asked for by writing (K-58 step 6, #3374). The operation calls `requestConnect(ctx, { provider, returnUrl?, subjectRef?, ttlSeconds?, owner? })` after its permission check, and the worker redirects to `connectRequestUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId })`, the platform's own page, which reads the request out of the scope, spends it once and starts the round. No platform credential is used. `requestConnectUrl` is deprecated; the route it calls stays accepted until K-58 step 7.
- d99ca35: contracts: `DEV_OUTBOUND_ENV` and `devOutboundOf`, the declared outbound hosts `substrat dev` hands a dev process.
  vertical-host: `localConnectorCalls`, `heldToOutbound`, `connectorDoorOf` and `mountConnectorCalls`, so a local run calls a connector through the routes a deployment serves, held to the declared hosts.
  control-plane-api: `devConnectorPlatform`, the control plane's connector proxy run over a dev server's SQLite host.
  cli: `substrat dev` hands the dev script `substrat.outbound` as `SUBSTRAT_DEV_OUTBOUND`.
- 17f36dd: Fortnox runs over the one connector call contract: its probes are calls the control plane makes in its own process (`runFortnoxCall`), opened by the company the connection is keyed on and the scope that owns it, and a stored connection's probe answers what the consent covers as a write of the connection's state, which the platform makes. Every Fortnox function is handed one connection instead of a `ScopeHost`: `bindFortnoxScope` takes a binding door, `sweepFortnoxLedger` and `pollFortnoxScope` the connection's door, `syncFortnoxScope`, `syncFortnoxSieFiles` and `syncFortnoxSupplierInvoices` the opened connection, `listFortnoxBindings`, `unbindFortnoxScope`, `fortnoxConnectionActivity` and `readFortnoxConsent` the connection's state, `probeFortnoxConnection` the credential and a `fetch`, and `fortnoxCredentialSummary` the stored credential. Bindings, cursors, holds, write-back tries, file ledgers, leases and the consent record keep their keys and shape. `@substrat-run/control-plane-api`'s keyed connector spec adds `probeWrites`, the prefix a probe may write, and a connection door's opener takes the scope that owns the connection.
- d8fbc54: A listed app takes no breaking promote within its major (K-65, #3539). A promote of a listed app is ranked by the rules `substrat changeset` writes with, and one ranked major, or one that cannot be ranked, is refused unless its semver major is greater than the version it replaces. No acknowledgement passes it, and a private app's promote is not judged.
  `@substrat-run/model-view/bump` is the classifier, moved from the CLI so a host can import it; `@substrat-run/cli` re-exports it unchanged.
  `substrat push` carries the vertical's `model.json`, `openapi.json` and `PERMISSIONS.md` verbatim in the manifest's new optional `artifacts`, and leaves them out with a warning when the stored manifest would pass the size bound. The control plane keeps them for a listed vertical only.
  Kernel: `releaseWithinMajorRefusal`, `breakingWithinMajorRefusal`, `majorOf` and `releaseArtifactsOf`. Both hosts refuse in the unit that moves the channel, where the listing is read. Contract tests: `listedReleaseContractSuite`.
- 396fcb2: Mail-in is handed one connection instead of a `ScopeHost`. `acceptInboundMail` takes the platform's lookup of an address by its minted tag, `deliverInboundMail` and `sweepMailIn` one address's connection (its state, doors into its scope and a recorder of its uses), and `probeMailInConnection` its state. An address's life (`requestMailInAddress`, `rotateMailInAddress`, `revokeMailInAddress`, `mailInAddressOf`, `mailInStandingOf`, `listMailInAddresses`) takes one tenant's address book, through which the platform creates, grants and revokes the connection; the deps no longer carry an actor, and a request names no tenant. Addresses, messages, quotas and counts keep their keys and shape. `@substrat-run/control-plane-api` adds `mintedConnectionDoor`, `mintedConnectionsByAccount` and `mintedConnectionBook`, the doors for a provider whose connections the platform mints.
- bdb3bbc: Microsoft 365 runs over the one connector call contract: its probes and its channel-folder writes are calls the control plane makes in its own process (`runMicrosoft365Call`), and every function is handed one connection instead of a `ScopeHost`. A stored connection's probe carries its mail-verified rows as the call's state; a write is handed the connection's state live and the event's attachments as streams. `bindMicrosoft365Scope` takes a bind door, `syncMicrosoft365Scope` and `sweepMicrosoft365Files` the connection's door, `listMicrosoft365Bindings` and `unbindMicrosoft365Scope` its state, `probeMicrosoft365Connection` the opened connection, `microsoft365CredentialSummary` and `microsoft365Certificate` the credential, and the write dispatch the delivery's connection. `microsoft365MailSender` is replaced by `microsoft365Mail`, from which the platform builds the kernel's `MailSender`; `registerMicrosoft365FilesConnector` is gone, and `declareMicrosoft365FilesConnector` takes any host with `registerConnector`. Bindings, item rows, write ledgers and mail-verified rows keep their keys and shape. `@substrat-run/control-plane-api`'s opened first-party connection also hands its egress unrecorded beside the recorded one, with `recordUse`, for a connector that records one use for several requests.
- 752863f: Planima runs over the one connector call contract: its probes are calls the control plane makes in its own process, and its sweep answers in the `sweep-connection` role's shape. `sweepPlanimaConnection` reads every binding of a connection in one call and answers what each scope lands, and the platform lands it, writing each scope's cursor only once all its pages landed. Every Planima function is handed one connection instead of a `ScopeHost`: `bindPlanimaScope` takes a binding door, `listPlanimaBindings`, `unbindPlanimaScope` and `planimaConnectionActivity` take the connection's state, and `syncPlanimaScope` and `sweepPlanimaPlan` are replaced by `readPlanimaScope` and `sweepPlanimaConnection`. `@substrat-run/control-plane-api` adds `connectionBindingDoor`, `landConnectionSweep` and `sweepFirstPartyConnection`.
- 48153f0: A purge schedule of `trash: { purgeAfterDays }` can be due by its trashed rows rather than an hourly pass (#3540, K-69): a scope arms its one alarm for its earliest due row, and the alarm asks its sweeper to run that scope's purges. Behind `SUBSTRAT_PURGE_DUE=event` (bound at upload from `VERTICAL_PURGE_DUE`) and the pure host's `purgeDue: 'event'`, off by default.
- 5cbbec6: Scrive runs over the one connector call contract: its probes and dispatch are calls the control plane makes in its own process, and every Scrive function is handed one connection (its credential, a recorded `fetch`, its own state and the doors the call needs) instead of a `ScopeHost`. `registerScriveConnector(host, options)` is gone: a host that runs the connector registers `scriveRegistration(options)` through `registerFirstPartyConnector` from `@substrat-run/control-plane-api`, which also exports the connection doors (`firstPartyConnectionDoor`, `openFirstPartyConnection`, `deliveryConnectionOf`) the sweep, the callback and a reconcile are now handed.
- 47b178c: A listed app's new major is served from a script of its own, beside the major it supersedes (K-65, #3539 part 2). The control plane's promote uploads it as a fresh script, `<stem>_m<major>`, and records the script the app was served from as an earlier major, with its end date: 90 days after the new major's first serve, or the later date stated with `substrat promote --earlier-major-ends <date>` (`earlierMajorEndsAt`). Every install of the earlier major stays on its script, with its data, and dispatches under that version's outbound hosts, peer calls and stores; new installs are born on the new major. An app that never releases a second major keeps its one script and name. This lifts the `new_major_unserved` refusal for a version the control plane can serve that way; a release into an earlier major than prod's is refused with `earlier_major_release`.
  Contracts: `Vertical.earlierMajors`, `earlierMajor`, `MAJOR_END_MIN_DAYS`, and `VerticalServingState.earlier`. Kernel: `HostAdmin.promoteVersion`'s `servesMajors`, `setVerticalServing`'s `supersede`, `ServingPointer.earlier`, `majorEndsAt`, `majorEndRefusal`, `earlierMajorsOf`, `supersededMajorsJson`, `SCRIPT_SERVING_VERSION_SQL`, `ON_EARLIER_MAJOR_SQL`, `EARLIER_MAJOR_RELEASE_REASON`. Control-plane client: `promoteChannel`'s `earlierMajorEndsAt`. Control-plane API: `majorServingRefFor`.
- 7ed6a48: Shopify runs over the one connector call contract on WooCommerce's platform half, and a keyed connector may ask for its sweep's record to be written back only over the binding the pass read (`syncWrite: 'swap'`).
- a7adfc9: contracts: the store envelope's version 2 (K-67) adds the actor line after the operation: `app` or `person:<kid>:<hmac hex>` for the caller audience, `platform` for the platform audience. `verifyScopeStoreCall` accepts both versions, and signers still send version 1 unless told otherwise. `SCOPE_STORE_ACTOR_HEADER` names the header on which a store entry hands its driver the actor.
  control-plane-api: both store entries, TypeScript and Python, accept both versions and hand the driver a version 2 call's signed actor on `x-substrat-store-actor`. No header the caller sent reaches the driver, so a version 1 call arrives with no actor.
  control-plane: ships the uploader that gives a store script the entry that verifies both versions.
- 42eae04: Stripe runs over the one connector call contract: its probes are calls the control plane makes in its own process (`runStripeCall`), opened by the account the connection is keyed on, and every Stripe function is handed one connection instead of a `ScopeHost`. `createStripeCheckout` takes the chosen connection's door, `handleStripeCallback` and `sweepStripe` a door held to one connection id, `bindStripeScope` a binding door, `listStripeBindings`, `unbindStripeScope` and `stripeConnectionActivity` the connection's state, `probeStripeConnection` an opened credential and `stripeCredentialSummary` the credential itself. Checkouts, references and the webhook keep their keys and shape, and a payment is opened, heard, swept and landed as before. `@substrat-run/control-plane-api`'s connection state gains `swap` (`FirstPartyConnectionState`), and `firstPartyConnectionDoor`'s opener takes the account a keyed connection is opened by.
- 2590574: WooCommerce runs over the one connector call contract: the control plane hands it one opened connection per call and no `HostAdmin`, in process, and holds its bindings, its choice of connection and its landing-key wait itself (`keyedSweeper`, `keyedDispatch`, `keyedInspection`, `keyedBindings`).

### Patch Changes

- e4efe22: An earlier major's end date is measured from the same instant its supersede is recorded at, so it is never a millisecond short of K-65's 90 days (#3539). `SupersedeMajor` now carries `supersededAt`, `supersedeMajor()` builds the pair from one instant, and both adapters record that instant and refuse an end under 90 days from it.
- Updated dependencies [fd1e996]
- Updated dependencies [18dfdd1]
- Updated dependencies [03cfce7]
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
  - @substrat-run/control-plane-client@0.11.0

## 0.219.0

### Patch Changes

- 8484742: Connectors: a provider consent round's signed state now has a dedicated key, `CONNECT_STATE_KEY`, set to the same value on the control plane and the dashboard. `signConnectState` and `verifyConnectState` take a `ConnectStateKeys` object (`connectStateKeysOf(env)` reads one from a worker's env), and refuse a key that is unset, shorter than 32 characters or equal to another secret the worker holds (`secrets.mjs check` and `push` refuse the same); consent rounds then answer "not configured" (503). The uploader never gives the key to a pushed vertical, and the deploy check refuses a vertical declaring a binding of that name. State minted before this release no longer verifies: a mailed connect link shows "no longer accepted", and its sender mints a new one. Set the key on both workers before deploying (`secrets/README.md`).
- Updated dependencies [9290962]
  - @substrat-run/kernel@0.219.0

## 0.218.0

### Minor Changes

- 0c989be: The delivery broker's dead letter can be seen and acted on (#3474). A team's owner or admin finds an app's undelivered messages under Data › Dead letter, with each message's content and the receiver's error, and can resend or discard each one. Platform staff see the same entries on the console's scope page, without content. The control plane decides who sees content: only the tenant's own credential gets it, and a staff read never does. A resend or discard writes an admin-log row (`resendBrokerDeadLetter`, `discardBrokerDeadLetter`), and a read writes an access row. vertical-host serves the doors at `/internal/broker/dead-letters` (plus `/resend` and `/discard`) when a deployment passes a `deliveryBroker`. A deployment without one answers 404. A new dashboard key, `dashboard:manage-dead-letters`, is held by owners and admins.
- 2f73fad: The control plane answers `GET /source-builds/toolchain` — the CLI and contracts versions the hosted builder builds with — and advertises it as the `source-builder-toolchain` platform feature, so a deploy can wait for the builder its release ships (#3503).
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
- 52f069d: A directory copy that paused and resumed is no longer reported as cut off by the next due pass.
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

- 0516ad7: Workers observability volume is measured per app and installation (#3358): with `OBSERVABILITY_VOLUME_ROLLUP=on`, the daily cost rollup reads each day's log lines and spans per script from the telemetry query (`createObservabilityVolumeReader`), with the tenant and scope a stamped line names and the stored size in bytes, and records them as `log_events`, `log_bytes`, `span_events` and `span_bytes`. A line naming a scope the directory holds and that scope's own tenant is attributed to that installation (`line`); the rest goes to the app's owner. Measured, not billed yet.
- 5db4c15: Workers trace rates are a per-app setting (#3358): `HostAdmin.setVerticalTraceSampling` stores an app's rate for its serving script and for its preview scripts (`traceSampling`, `previewTraceSampling` on the registry row), its owner sets them from the dashboard's Settings → Tracing, and each upload declares the higher of the app's rate and the environment's default (`effectiveTraceSampling`; `VERTICAL_PREVIEW_TRACE_SAMPLING` joins `VERTICAL_TRACE_SAMPLING`). The egress report asks about the serving script too, and lists the scripts that recorded no span (`unobserved`, `spansRecorded`), so an untraced app reads as not observed rather than clean.
- 5f58671: A store-driver approval names the release's foundation version beside its schema (#3175). This is for a driver that rewrites its level-0 foundation in place when it wakes a store. `substrat store-driver approve` takes `--foundation <n>`, the approval records it and keeps it fixed for those bytes, and the approval result and `store-driver status` show it beside the current good release's. `substrat.selfcheck` may answer `foundation`, and the canary refuses a release whose reported foundation differs from the approved one. A rollout, rollback, return or script build that would lower the foundation a script runs is refused, as it is for the schema. A driver with no foundation leaves the field out.
- 1199e86: A backup, or a restore of a backup, whose scope stores take more than one request's budget (300 pages or 20 s) now goes on in a background job instead of refusing (#2854). `POST …/backups` answers 202 with the backup's `capturedAt` while the job writes the store pages and the manifest; asking again with `{ capturedAt }` answers the backup once it is done. `POST …/backups/:capturedAt/restore` answers 202 while the job stages the stores, and the call after it is done loads the scope and commits them. A reap's own backup and a restore of an uploaded dump still refuse past the budget. The API takes the job store as `storeMoveJobs`; the hosted control plane runs it in `ScopeCopyJobDO`.
- 7dcef43: Speech-to-text calls are metered (#3321): `createModelHost(...).transcribe` runs a transcription on the Workers AI binding through AI Gateway and records one `ModelUsageLine` counting the audio bytes sent (`unit: 'audio-byte'`, `quantity`), priced from the new unit rate card at a stated bytes-per-second basis. The line and the model-usage ledger carry `unit` and `quantity`, NULL on token lines.

### Patch Changes

- c4253aa: Broker to broker and request-reply (K-74, A3): a delivery broker given a `relay` hands each event it holds to every subscribing app's broker through the router, once per app, and takes theirs; each hop drops a repeat by message id. An event crosses only as the producer's own export read releases it (`exportOneVia`), and an app with no broker yet is a settled hop, not a retry.
  A request records who waits for it and until when; its reply is paired once and handed to a resume target, and a reply at or after the deadline is refused and logged. `BrokerRelay`, `RELAY_SUBSCRIPTION`, `BROKER_WAIT_MAX_MS`; the relay's tables are step 4 of `BROKER_SCHEMA`, and a subject's erasure in the broker reaches the requests, replies and failure texts it keeps there, and screens what arrives after.
  Contracts: `relayMessage`, `relayHandoff`, `relayEnvelope` (K-66's caller lines), `relayAnswer` and `BROKER_RELAY_PATH`, which the router may sign.
  `InProcessDeliveryBroker` and `defineDeliveryBrokerDO` take `relay` and expose `acceptRelayed`, `request`, `reply`, `waitOf` and `relayHops`. vertical-host's `/internal/broker-relay` door takes a `deliveryBroker` dep, and answers 404 without one.
  `brokerRelayContractSuite` and `createRelayTestNetwork`, run by both adapters. The platform entry is re-emitted for the new router-signed path.
- d923f9b: The lake drain can seal each event's personal data under its subject's own key, so an erasure reaches the lake copy (#3464, K-37 limit 6). `drainScopeEvents` takes `sealEventPayloads`. With it set, every classified payload is sealed through `sealSubjectPayloads` in one call per batch, and ships in the backup cell's `{"__sealed": …}` shape, which contracts now publishes as `lakeSealedPayload`. A tombstoned subject's payload ships as `null`, and a seal that fails ships and stamps nothing. The control plane turns it on with `LAKE_PAYLOAD_SEAL=on`, which is off by default, for the pass and a scope's kicked drain alike. `createSubjectKeys` reads a batch's keys in one call (`SubjectKeyRecords.readMany`, which both adapters fill). It also re-reads after minting, so a sealer that loses the insert to another sealer uses the stored key, and one that loses to a shred refuses.
- Updated dependencies [d818f4b]
- Updated dependencies [c1f350b]
- Updated dependencies [7e7e5af]
- Updated dependencies [66c2875]
- Updated dependencies [c4253aa]
- Updated dependencies [508692d]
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
  - @substrat-run/control-plane-client@0.10.0

## 0.216.0

### Minor Changes

- d23b8c9: The control plane's daily directory copy succeeds again. A copy that outgrew one scheduled pass was cut off and left its snapshot behind, and every later attempt then failed while dropping it and resetting the directory. The leftover is now dropped in its own steps, a copy longer than its budget pauses and the next pass resumes it, and a failed or cut-off copy is recorded as an ops failure. `DirectoryBackupStore.lastAttempt` now returns the attempt record, which can carry a paused copy.
- 6da4d11: Ops failures, sweep runs and the model-usage ledger can read history before the directory's 35-day window from the lake (K-70), on the same switch as the admin log (`DIRECTORY_LAKE_READS`, off by default, with a compare mode).
- d6cd1a3: Ops failures and sweep runs may be pruned to the directory's 35-day window once the lake holds them (K-70), now that their history readers read the lake; the prune stays off unless `DIRECTORY_LAKE_PRUNE` names them and reads are on.

### Patch Changes

- Updated dependencies [40c58f5]
- Updated dependencies [84ad789]
  - @substrat-run/kernel@0.216.0

## 0.215.0

### Minor Changes

- 27b025e: A hosted scope with work for the platform now wakes itself (K-69, step 4 of the tenant-scale RFC). After a commit that enqueues a platform intent or leaves an event unshipped, the scope arms its alarm and asks the control plane for its own drain, within seconds for an intent and within five minutes for the lake. While the work stays, it looks again on a back-off capped at 15 minutes. A scope with nothing pending arms nothing, so an idle scope costs no request. The control plane's `SCOPE_WAKE_PHASES` (`platform-requests`, `events`, unset by default) hands each phase to the scopes: the per-scope drain object then ships the scope's events to the lake too, and the scheduled pass only checks, leaving work younger than an hour to its scope and draining older work as before. Each check is logged as `scope-wake-check`. A kick to a `defineKickCoalescerDO` object may name what it wants, and its pass is handed the union (`KickWants`); a pass's `more` may name the part that had more. The scope's drain object uses it so a lake-only drain runs no intents. The kernel exports `drainScopeEvents`, the pass's event drain takes `eventDrainCheck`, and the intent drain takes `holdFrom` and reports `leftToScope`.

### Patch Changes

- Updated dependencies [291c401]
- Updated dependencies [27b025e]
  - @substrat-run/kernel@0.215.0

## 0.214.0

### Minor Changes

- fdfcc48: A store can now connect its own Fortnox company. When each install of an app is a store that keeps its own books, the app starts the consent round from the store with `owner: 'scope'` (`requestConnectUrl`), and the round ends in that install's own connection, bound to that install alone, so each store lands only its own company's ledger. A re-consent of the same company from the same store rotates its connection, and the same company connected from another store is that store's own. The dashboard lists the connection on its install's Integrations tab, marked as its own, and disconnecting it stops only that store's sync. A Fortnox connection made from the dashboard or a connect link stays the tenant's, as before. In `@substrat-run/control-plane-api`, the connect-url relay takes `owner: 'scope'`, and `POST /tenants/:tenantId/connections/consented` stores and binds a scope's own round after verifying its signed state.
- d419e56: After a promote, a scope now asks for its provision reconcile on its next wake instead of waiting for the batched pass (K-69, step 5 of the tenant-scale RFC). The first time a scope object runs its migration pass on a version it has not asked about, it writes one `provision-reconcile` intent into its own journal, once per version, never from a copy, never after a failed migration, and never into a full journal. The response that woke it flags a drain, and the control plane reconciles the scope against the version it runs if the directory says it is behind, with the batched pass's own rule, reach and receipt. `PROVISION_RECONCILE_ON_WAKE=off` turns the handler into a no-op, and the batched pass (`PROVISION_RECONCILE_BATCH`) stays on beside it for now. Staff read how far a vertical's installs have come at `GET /verticals/:slug/reconcile-progress`, idle installs included, and the console shows it on the vertical's page. Contracts adds `PROVISION_RECONCILE_KIND`, `provisionReconcilePayload`, `provisionReconcileResult` and `reconcileProgressReading`. The kernel adds `provisionReconcileTarget` and `reconcileProgressOf`, and refuses `provision-reconcile` from module code. The control-plane API adds `provisionReconcileHandler`, `reconcileOnWakeEnabled`, `readReconcileProgress` and the staff client's `readReconcileProgress`.
- 72300c5: Platform usage prices each day per meter (`wouldCostByDimension`, for the day and for each app in it), and the dashboard's Billing chart opens a breakdown of what a bar went on when you hover or focus it.

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/kernel@0.214.0
  - @substrat-run/control-plane-client@0.9.14

## 0.213.0

### Minor Changes

- b6ac54e: The directory can prune a captured data set to its 35-day window once the lake provably holds the rows (K-70), behind a switch that is off by default and only for data sets whose history is read from the lake.

### Patch Changes

- Updated dependencies [b6ac54e]
- Updated dependencies [86b1995]
  - @substrat-run/contracts@0.213.0
  - @substrat-run/kernel@0.213.0
  - @substrat-run/control-plane-client@0.9.13

## 0.212.0

### Minor Changes

- 7506838: The directory gets an outbox to the lake for its own logs and meters (K-70): capture per data set, off by default, written in the same transaction as each row, drained by the scheduled pass, and a dry-run-first backfill of the rows it already holds.
- f7dae19: The admin log and a tenant's export can read history before the directory's 35-day window from the lake (K-70), behind a switch that is off by default and has a compare mode; a staff read of the lake's directory table is recorded in the access log.

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/kernel@0.212.0
  - @substrat-run/contracts@0.212.0
  - @substrat-run/control-plane-client@0.9.12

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

- 7c0acd7: The Pipelines lake sink now sends each event's `delegation` (the app that acted for the person, or null). The live stream must be recreated from the current stream schema before this is deployed.
- ae9dfd2: Subject access now pages a declared entity's rows by primary key instead of by offset, so a row written or deleted while a package is being read no longer repeats or skips another of the person's rows. An entity's erasure declaration carries its primary key, derived from the model. A manifest derived before that still parses, and its rows are paged by offset as before. Each page's records and each package's records now say how they were paged (`paging: 'key' | 'offset'`), so a package can state when its paging was not stable against writes.
- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0
  - @substrat-run/kernel@0.211.0
  - @substrat-run/control-plane-client@0.9.11

## 0.210.0

### Minor Changes

- 512c5a8: `GET /verticals/:slug/builds/:revision` answers the recent version already built from a source revision; the studio's Run binds it instead of building the same commit again.

### Patch Changes

- Updated dependencies [5c87d2a]
- Updated dependencies [9287e1d]
  - @substrat-run/contracts@0.210.0
  - @substrat-run/kernel@0.210.0
  - @substrat-run/control-plane-client@0.9.10

## 0.209.0

### Minor Changes

- fa85e62: Platform usage counts what it was missing (#3316). The entry the platform uploads in front of every vertical now names a scope's Durable Object when the vertical cannot, so a preview fork's rows are charged to the team whose preview it is rather than left unattributed. This holds for every script uploaded after the release: a vertical uploaded before it is attributed once it is pushed again, and a fork already reaped stays unattributed. The daily cost rollup also reads Cloudflare Containers usage — CPU, memory, disk and egress — and the builder labels each sandbox with the team it runs for, so builder time appears on that team's Billing page. Days already read before the release gain container rows only through the staff backfill (`POST /meters/cloudflare-costs/containers`).

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/kernel@0.209.0
  - @substrat-run/control-plane-client@0.9.9

## 0.208.0

### Minor Changes

- 188d7a2: Platform usage, priced (#3316): the Billing page shows per day what a team's apps used of the platform and what it would cost at the platform's price, by app and live or preview, marked not charged. The console shows staff each tenant's cost, markup and price per day, with its costliest verticals, its preview share and the unattributed residual.

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0
  - @substrat-run/kernel@0.208.0
  - @substrat-run/control-plane-client@0.9.8

## 0.207.0

### Minor Changes

- 98e8423: Preview forks can copy less than all of prod (#3232). `substrat preview create --sample <n>` copies the newest n rows of each table, among those whose parents it copied, and the events, attachments, grants and links about them. `--max-rows <n>` counts the rows a fork would copy before it starts and refuses it above n, with the count and the largest tables; `--sample-over-cap <n>` copies that sample instead. The generated deploy workflow passes them from the `SUBSTRAT_PREVIEW_SAMPLE`, `SUBSTRAT_PREVIEW_MAX_ROWS` and `SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP` repository variables; unset, a preview copies prod whole as before.

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/kernel@0.207.0
  - @substrat-run/control-plane-client@0.9.7

## 0.206.0

### Minor Changes

- 5244ed9: The platform keeps what Cloudflare bills it for, per tenant, vertical and scope: a daily cost rollup reads each closed day of Workers CPU, Durable Object requests, rows read and written, storage write units and duration from Cloudflare's analytics, with the 95% confidence interval where a dataset is sampled, and attributes each row through the directory (a Durable Object to the scope whose object id the directory recorded, a script to its vertical, version and owner on that day). Quantities only, no price. Each scope's object id is learned from the script that holds its data (`/internal/scope-object-id`), and staff read the rollup at `GET /meters/cloudflare-costs` and load an older snapshot day at `POST /meters/cloudflare-costs/days`.
- ff7fc65: An app's installs can be paid into different Stripe accounts: the landing pass binds each install to one payment connection only (`ConnectionBinder.exclusive`), and a tenant chooses which on the app's Integrations tab (`PUT /tenants/:t/scopes/:s/connections/:provider/choice`).
- 03d8f69: The markup schedule (#3316): what a tenant is charged over cost is now data in the control plane, a default plus dated overrides per tenant, billed dimension and kind, set by staff and recorded in the admin log. Prices are computed at read with the decimal helpers; the model ledger and the builder studio price model calls from it, at today's 30%.
- 498e9a4: Model tokens are marked up 30% over the provider's list price, up from 20%, everywhere the platform prices them: the default margin on platform-provided model calls a vertical makes (`DEFAULT_MODEL_MARGIN_PERCENT`, still overridable with `MODEL_MARGIN_PERCENT`), the hosted code-review spend limit that counts at that rate, and the builder studio's Usage pane. The builder now computes its factor with the ledger's `marginFactor` instead of a second copy.
- 866be58: Model usage is reconciled against what Cloudflare saw (#1054). Each closed UTC day of the model usage ledger is compared, per tenant, scope and model, with AI Gateway's analytics (the five attribution keys ride as gateway metadata) and Workers AI's. Each row is matched, a discrepancy (fewer successful gateway requests than ledger lines, or a cost difference beyond $0.01 and 10%), ledger-only, or gateway-only. A gateway-only row is a call no ledger line accounts for: the model host never raised a `model-usage` intent. Gateway calls with no attribution, calls for a tenant this directory does not hold (another environment in the same account), and Workers AI calls that went through no gateway (estimated at $0.011 per 1,000 neurons) are totalled beside the rows. The ledger is never corrected from either source.

  - contracts: `modelReconciliationDay`, `modelReconciliationRow`, `modelReconciliationStatus` and `modelReconciliation`, and the `model-reconcile` sweep-run kind.
  - control-plane-api: `reconcileModelDay` (the fold), `createCfModelCostReader` (one GraphQL read per day; it refuses an answer at the 10,000-group ceiling rather than reconcile part of a day), `reconcileModelDays`, `runModelReconciliationPass`, and the staff-only `GET /model-usage/reconciliation?since=&until=` (closed UTC days, at most 14, computed on request; 501 without a cost reader).
  - control-plane: the scheduled pass reconciles each closed day once, two days a pass and seven days back. It files each gateway-only row, each discrepancy, and the day's no-gateway Workers AI total as staff ops-failure rows with no tenant (`sweep.model-reconcile`), and writes a `model-reconcile` sweep-run row per day. Production only, through the checked-in `MODEL_RECONCILIATION` var.
  - console: Sweep runs can filter to "Model reconciliation".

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
  - @substrat-run/control-plane-client@0.9.6

## 0.205.0

### Minor Changes

- b83cf97: Subject access (D-74), the door: `POST /tenants/:t/scopes/:s/subjects/:id/access` returns one person's package (their events and records, other people masked, recipients marked not available) with an HTML page, and records a `subjectAccess` admin row holding counts and the request's reference. A team's owner or admin runs it from a new Personal data section of the app's Data tab, behind `dashboard:subject-access`, and Audit shows it under their name.

### Patch Changes

- 3b8ba29: Platform sign-in can no longer leave an Auth Server holding a relay secret the relay has rotated away: overlapping reconciles take turns to hand out a secret, each secret carries a generation the install checks, and an install holding a dead one gets a fresh one on its next reconcile.
- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/kernel@0.205.0
  - @substrat-run/control-plane-client@0.9.5

## 0.204.0

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0
  - @substrat-run/control-plane-client@0.9.4
  - @substrat-run/kernel@0.204.0

## 0.203.0

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/control-plane-client@0.9.3
  - @substrat-run/kernel@0.203.0

## 0.202.0

### Minor Changes

- d8530ae: An app's mail-in address in the dashboard: Settings → Integrations shows it with its counts, and a team owner or admin can get, replace or turn it off and set who may send. The control-plane API gains `GET`/`POST /tenants/:t/scopes/:s/mail-in` over a host-injected `mailIn` door, and contracts gain `mailInAddressAct` and `mailInStanding`.
- 44ce6fd: A managed tenant's sign-in client is registered once at its manager's auth server, keyed by its scope, so a retried `provision-tenant` reuses it. Deleting the tenant takes it off that auth server's account pages, and reaping it removes its client there too (#3261).
- b59a4af: Code reviews are shown priced at zero beside what they would cost. The model-usage summary takes the scopes whose lines are zero-rated, and each row and the totals carry `zeroRatedCalls` and `zeroRatedUsd`, left out of `billedUsd`. A team's usage gains a `reviews` block (tokens, would-be cost, charged), which the dashboard's Billing page shows as "free in preview". The console's model-usage table shows the zero-rated amount.
- f642a08: An Auth Server install can ask the platform to register it for platform-provided social sign-in itself (#1544). Opening its Connections page asks when it holds no relay client or lacks a provider the relay serves, at most once an hour, and a "Set up platform sign-in" button asks on demand and shows what the platform answered. The platform reconciles only the calling install's own scope, and never rotates the secret of an install that says it already holds a client.

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/kernel@0.202.0
  - @substrat-run/control-plane-client@0.9.2

## 0.201.0

### Minor Changes

- 1f564fe: A `provision-tenant` request may name one of the manager's own team auth servers in `instance.signIn.issuer`. The platform then registers the new tenant's sign-in client there, delivers it as the tenant's `substrat:auth`, and lists the tenant on that auth server's account page for its members (#3202).

### Patch Changes

- 178ff5d: The Operation facet of the request and line reads lists its top 7 values, as the observability design draws it; the path, entity and process-state facets keep 10.
- d64e270: A carry never wipes a copy on a deployment built before the fenced wipe: it stays retained, reached by reap and erasure. A carry whose bind landed leaves its destination to the move that took the route off it. A push and a rollback across such a deployment can no longer lose both copies (#3230).
- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0
  - @substrat-run/control-plane-client@0.9.1
  - @substrat-run/kernel@0.201.0

## 0.200.0

### Minor Changes

- 6811a2b: A copy of a scope into another scope's store is refused before its first page when the source is larger than `COPY_MAX_BYTES` (4 GiB, `copyMaxBytes` on `createControlPlaneApi`). The refusal is a 413 naming the size, where the copy used to fail at the destination's commit. `beginTransfer` and `transferScope` take the limit as `maxBytes`.
- b205207: A Stripe key for another account no longer has to be refused. The platform now tells Stripe connections apart by the account and mode Stripe names for the key, so a key for the same account replaces the old one, and a key for another account (or a live key beside a test one) becomes a second connection, listed on its own in the dashboard. A connection made before this holds no account and keeps the old rule until it is disconnected. In `@substrat-run/control-plane-api`, a connection inspector can declare `accountFromProbe`, and the connection upsert then takes the account from the provider's connect-time probe: the probe runs before the store, and a probe that cannot name the account stores nothing.
- f648aa8: One WooCommerce product or order that cannot land no longer stops everything after it. A row the connector cannot read faithfully (a decimal-comma price, a stock count that is not a number) is skipped at once; any other failure on one record holds only its own walk, for three passes, before it is skipped too, and orders keep landing meanwhile. Skipped records are kept with their error, tried again hourly, and cleared when they land. The connection's activity reads "stalled at product 123" or "synced — 2 skipped", with each record's error. `listBindings({ …, health: true })` in `@substrat-run/vertical-host` answers each binding's health — the records it waits at and the ones it skipped — and lists the tenant's connections bound to the scope too, marked `owner: 'tenant'`. The `connectionBindingHealth` schema is in `@substrat-run/contracts`, and `ConnectionScopeBinding` in `@substrat-run/control-plane-client` may carry it.
- d16a696: A store can now connect its own WooCommerce shop. When each install of an app is a store with its own shop, the app connects the shop as that install's own connection and binds it on request, so each install receives only its own shop's products and orders, and never another store's customers. The dashboard lists such a connection on its own install's Integrations tab, marked as its own, and disconnecting it stops only that install's sync. In `@substrat-run/control-plane-api`, a connection inspector can declare `scopeOwned`, and the tenant's verify and credential routes then answer for a scope's own connection through it.

### Patch Changes

- 2c4a11d: A connector binding that fails a sweep, or a requested sync, is now filed as a pair under the pass's reference: a row for the connection's tenant carrying the app's scope, in the platform's words (with the connector's `said` when it gave one), and staff's row with the failure's own text (#3235). An app's Failures view and fleet health now include its own connector failures. A failure that names no scope stays staff's alone. kernel: `withheldOpsFailure` takes an optional `opening` for staff's row. control-plane: the failure digest pairs rows by scope too, so two bindings filed in the same instant stay apart.
- 20cdb03: A connector's call into an app (`/internal/connector-invoke`) now writes one invocation line, of the new kind `connector`, so the app's Logs list each record a connector landed or failed to land (#3235). The line carries ids, the operation, `connection` as who it ran as, the outcome, the kernel's problem code and what the operation emitted, by count and type; never the provider's input or the error's text. adapter-cloudflare writes it from `connectorInvokeLocal`, so an app writes it once it is built against this release. control-plane-api: `connector` is a value of the `kind` facet. dashboard: the Logs page names it "connector call".
- d62a936: `HostAdmin.putConnectorStateFenced(id, { key, expected }, writes)` writes a batch of connector-state rows only if one other row, the fence, still holds `expected`. The fence check and the writes run in one transaction on both scope hosts. A vertical connector's answer under a scope's state lease is now written fenced on that lease. A call that took the lease over can no longer have its writes interleaved with an earlier call's.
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
  - @substrat-run/control-plane-client@0.9.0

## 0.199.0

### Minor Changes

- d338fe4: A tenant created through `provision-tenant` gets the default hostname `<tenant-slug>-<vertical>.global.<base domain>`, with the scope id's last six characters appended when another app holds that name. The request's result records it as `hostname`.
- cdd061a: A `provision-tenant` request can name the requester's verified address as `instance.ownerEmail`. The new scope's owner seat then opens no first-sign-in window, and only a sign-in whose issuer verified that address claims it. A claim link still works.

  A vertical's `onProvision` hook must pass `ownerEmail` on to `setPendingOwner` and return what it answers. The provision route refuses (501) a request naming an address that the hook did not report reserved, and the platform fails such a `provision-tenant` request without activating the scope, so a vertical that cannot reserve the seat never leaves the window open on a tenant reported as created. Deleting a scope deletes the address its seat was reserved for, and a claim clears it.

  `GET /api/me` (`mountSession`) adds `ownerAddressReserved: true` to its `needs-setup` answer while the seat is reserved for an address, so an app offers a sign-in there instead of sending the owner for a claim link; the address is never in the answer. A worker that resolves its own callers uses vertical-auth's new `resolveSignedIn`, which claims a reserved seat for the verified address after `resolvePrincipal` finds nobody.

- 1227128: Your app can take payments through your own Stripe account. Connect Stripe from the dashboard with a restricted key; Test connection names the account and says whether it is live or test mode. A connection stays on that account and mode: a new key for the same one replaces the old, and a key for another account, or a live key replacing a test one, is refused and is connected as a new connection. Your app's worker calls `requestCheckout()` from `@substrat-run/vertical-host` to open a hosted checkout and sends the buyer to Stripe's page. The outcome lands back through the operation your app declares, as a `paymentChange`, a new provider-neutral payment shape in `@substrat-run/contracts`. Stripe's webhook only prompts the platform to read the outcome back from Stripe, and a regular pass catches anything a webhook missed. One reference is never charged twice, and a preview never charges anyone.

### Patch Changes

- d338fe4: A retried `provision-tenant` request finishes activating a default hostname an earlier pass bound but left pending.
- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0
  - @substrat-run/control-plane-client@0.8.1
  - @substrat-run/kernel@0.199.0

## 0.198.0

### Minor Changes

- 67d3b63: `substrat promote --review-only` reads what a promote to prod would change without promoting, and `substrat status` shows what prod serves, the promote waiting and what it needs, previews and recent failures; a builder may now read a promote's impact before promoting.
- f57381d: A version's declared delegations travel in its permission registry: `substrat push` refuses a delegated key no module declares or one reserved to a system principal, the permission digest moves when a delegation changes (and stays put for a vertical that declares none), the promote diff lists each change by actor, keys and channels, and the control plane serves them on a version's flow.
- f2ef2be: Tenant tokens can carry an `issuerConfig` claim (`POST /tenant-tokens` takes `issuerConfig: true`), and with `requireIssuerConfigClaim` on, `/configure` refuses the issuer-only config keys (delegations, places, resources, redirects, an app's `substrat:auth`) from a tenant credential minted without it, with a 403 naming the prefix (#3177). The dashboard mints with the claim. The control plane's `CONFIGURE_REQUIRE_ISSUER_CLAIM` switch ships off: turn it on once this dashboard is deployed, so no isolate is still holding a token minted before it.
- e52951e: `substrat changes` lists a vertical's open changes, whichever provider holds them: its GitHub pull requests, or a studio project's chat branches, each with its checks and its preview (`GET /verticals/:slug/changes`, for a builder and the dashboard's team credential alike). A repository that cannot be read answers why instead of failing, and checks the GitHub App may not read show as `unknown` with the reason.

### Patch Changes

- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [f57381d]
- Updated dependencies [db1b0df]
- Updated dependencies [70d8dc5]
- Updated dependencies [67d3b63]
- Updated dependencies [f57381d]
- Updated dependencies [e52951e]
  - @substrat-run/contracts@0.198.0
  - @substrat-run/kernel@0.198.0
  - @substrat-run/control-plane-client@0.8.0

## 0.197.1

### Patch Changes

- 199be8c: control-plane-api: a connector dispatch or bind waits for a sweep writing the same scope's state, so the two can no longer push it over the cap together; a call that outlives its lease has its answer dropped, never written.
  control-plane: a scope record a router kick could not read is logged.
  router: the kick flags are no longer handed back to the caller; the intent flag's value is an internal scope id.
- Updated dependencies [f3c4166]
  - @substrat-run/contracts@0.197.1
  - @substrat-run/kernel@0.197.1

## 0.197.0

### Minor Changes

- 361c67b: The builder studio can run a preview on a copy of the installed app's production data, beside the sample-data one (#3108). A fork of production data asked for by a credential that names a person, as the studio's and the dashboard's do, now needs that person to be the app's owner, or to hold every role the owner holds in the app itself. `GET /verticals/:slug/previews/fork-check` says whether a fork would be admitted and why not, and the studio's membership read carries the login's principal in each team.

### Patch Changes

- 2fd76c2: contracts: download links, the read-side counterpart of upload links: the mint input, the path, and two kernel-authored events (`attachment.download-link-minted`, `attachment.download-link-revoked`).
  kernel: `ctx.attachments.mintDownloadUrl` and `revokeDownloadLink`; `ScopeHost.openDownloadLink` reads one file as the principal who minted the link, re-checking their read key on every read.
  adapter-sqlite: download links, in a new `_substrat_download_links` spine table that a copy leaves behind.
  adapter-cloudflare: download links, in a new `_substrat_download_links` spine table that a copy leaves behind.
  contract-tests: `downloadLinkContractSuite`, which both adapters run.
  vertical-host: `mountDownloadLinkRedeem` serves a download link's file, streamed and seekable, and `workerDoor({ attachments: true })` mounts it; the invocation log redacts its secret.
  control-plane-api: the platform entry re-emitted, so a pushed vertical's invocation log redacts a download link's secret.
  create-substrat: the template's comment names download links.
- Updated dependencies [7b93798]
- Updated dependencies [2fd76c2]
- Updated dependencies [361c67b]
  - @substrat-run/kernel@0.197.0
  - @substrat-run/contracts@0.197.0
  - @substrat-run/control-plane-client@0.7.0

## 0.196.0

### Patch Changes

- 2c64f1a: A seeded preview of a deployment that predates `/internal/seed-world` is `unseeded`, with a note naming the vertical-host to push with, instead of failing preview create with "the input did not parse".
- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0
  - @substrat-run/control-plane-client@0.6.18
  - @substrat-run/kernel@0.196.0

## 0.195.0

### Minor Changes

- 7ce7202: A clean-room preview created with `seed: true` holds the version's sample world, and anyone on the team signs in to it by picking a persona at the control plane's persona issuer (#3108). The builder studio's Run asks for one. A version that declares no world gets an `unseeded` preview, which `preview create` marks.

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0
  - @substrat-run/control-plane-client@0.6.17
  - @substrat-run/kernel@0.195.0

## 0.194.0

### Patch Changes

- 7d95a78: A connector sweep row that says a binding did not land now says why, when the connector can say it in its own words: for Fortnox, the supplier invoice and the field it could not read, or the HTTP status Fortnox answered. The provider's own text still goes only to staff's row under the reference.
- Updated dependencies [7d95a78]
- Updated dependencies [0dab770]
  - @substrat-run/kernel@0.194.0
  - @substrat-run/contracts@0.194.0
  - @substrat-run/control-plane-client@0.6.16

## 0.193.0

### Patch Changes

- 15e97c6: The router kick drains the scope a platform intent went into, not only the routed one: `onPlatformRequests` reports the scope, `kickFlags` writes it into `x-substrat-platform-request`, and the control plane honours it within the routed scope's tenant and vertical. A vertical-defined connector's binding can be polled on request (`verticalConnectorScopeSync`), so its connect-time sync and "sync now" run instead of answering 501.
- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0
  - @substrat-run/kernel@0.193.0
  - @substrat-run/control-plane-client@0.6.15

## 0.192.0

### Patch Changes

- Updated dependencies [d272d9b]
  - @substrat-run/kernel@0.192.0
  - @substrat-run/contracts@0.192.0
  - @substrat-run/control-plane-client@0.6.14

## 0.191.0

### Patch Changes

- Updated dependencies [5464d57]
- Updated dependencies [ca94c35]
- Updated dependencies [86e51bd]
  - @substrat-run/kernel@0.191.0
  - @substrat-run/contracts@0.191.0
  - @substrat-run/control-plane-client@0.6.13

## 0.190.2

### Patch Changes

- 5631f4c: The hosted sign-in screens are light by default, an issuer has a theme of its own, and a theme can carry raw CSS. Better Auth 1.7.18.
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
  - @substrat-run/control-plane-client@0.6.12
  - @substrat-run/kernel@0.190.0

## 0.189.0

### Patch Changes

- c1f40c2: A connection bind that fails in the connector or in its audit record answers which connector failed and a reference, not a bare 500.
- c1f40c2: Pushed verticals upload with Workers invocation logs off, and log reads drop the platform credential headers from runtime records already written.
- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/contracts@0.189.0
  - @substrat-run/kernel@0.189.0
  - @substrat-run/control-plane-client@0.6.11

## 0.188.0

### Minor Changes

- da48705: Deleting a scope now fences its stores. A deletion path sends `substrat.fence`, which the store entry answers in front of any driver: it marks the object, waits for the calls inside it, and hands the driver its `substrat.wipe`. The object then answers 410 `store_fenced` to a vertical's call, whenever it was signed, and refuses the platform's stage and commit, so nothing can recreate a deleted store. The retention sweep takes its copy-move claim before it fences, so a refused reap leaves the stores whole. A vertical reads a fenced store as `not_found`, with `storeCode: store_fenced`. Where a scope's row stays, the directory records the fence first (`markScopeStoresFenced`), and the scope then cannot be unarchived, restored into, backed up, forked or pulled whole, nor its tenant un-deleted. A reap asked again on such a scope takes no new backup. The platform sweep takes `reapTenantScopeFn`, the per-scope reap a tenant reap composes. The control plane uploads store scripts from its own bundled entry, so it deploys first and its walk replaces them; until the walk reaches a script a reap gets 502 and fails closed, after a snapshot or preview reap has unbound its names. No driver release is approved in production yet.

### Patch Changes

- Updated dependencies [8bbd127]
- Updated dependencies [da48705]
  - @substrat-run/kernel@0.188.0
  - @substrat-run/contracts@0.188.0
  - @substrat-run/control-plane-client@0.6.10

## 0.187.0

### Patch Changes

- Updated dependencies [c31c3d6]
  - @substrat-run/contracts@0.187.0
  - @substrat-run/kernel@0.187.0
  - @substrat-run/control-plane-client@0.6.9

## 0.186.0

### Minor Changes

- 6a3b322: contracts: `codeForRefusalStatus` (the code a status-only refusal carries, never moving its status) and `problemCodeOf` (the taxonomy code a parsed refusal body declared).
  control-plane-api: `ConnectionRelayError` and `ConnectUrlRelayError` carry the `code` their status does, and their refusals answer with it.
  vertical-host: the connection, connect-url, connect-link and mail-in errors expose the platform refusal's code as `problemCode`, and read its sentence with `problemDetail`.

### Patch Changes

- aba7e34: contracts and control-plane-api: the relay refusal codes' doc comments say which statuses carry none, and why a 403 is `forbidden`.
- Updated dependencies [589ae99]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0
  - @substrat-run/control-plane-client@0.6.8
  - @substrat-run/kernel@0.186.0

## 0.185.0

### Minor Changes

- cffd8d7: Meter how long each successful hosted build worked, per tenant and vertical, and report it in a team's metered usage.

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0
  - @substrat-run/kernel@0.185.0
  - @substrat-run/control-plane-client@0.6.7

## 0.184.0

### Minor Changes

- f1bd46f: Keep what stopped a platform build: an interrupted build's runtime error goes on a staff-only failure row, and staff can read a build's record by id.

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0
  - @substrat-run/control-plane-client@0.6.6
  - @substrat-run/kernel@0.184.0

## 0.183.0

### Minor Changes

- 6a85238: `GET /tenants/:tenantId/metered-usage` answers a `days` row for each closed UTC day, and the kernel exports `STORAGE_HISTORY_LIMIT_MAX`.
- 405d856: A builder turn now counts against the team it ran for: each turn files one line in the platform's model usage ledger, so it shows on the team's usage page and the console's meters. `POST /model-usage` is the staff-only door, idempotent on the caller's `requestId`.

### Patch Changes

- aa567d3: A hosted vertical's model usage reaches the ledger: the drain now files each line under the scope's own vertical instead of refusing it because the host labelled it with its package name.
- Updated dependencies [6a85238]
- Updated dependencies [c17ba1a]
- Updated dependencies [aa567d3]
  - @substrat-run/kernel@0.183.0
  - @substrat-run/contracts@0.183.0
  - @substrat-run/control-plane-client@0.6.5

## 0.182.0

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0
  - @substrat-run/control-plane-client@0.6.4
  - @substrat-run/kernel@0.182.0

## 0.181.0

### Patch Changes

- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0
  - @substrat-run/control-plane-client@0.6.3
  - @substrat-run/kernel@0.181.0

## 0.180.0

### Patch Changes

- 810378a: The Python store entry finds its object's storage on a deployed runtime. Spending a nonce (K-59) read `ctx._ctx`, which only the SDK `pywrangler` installs provides, so every call to a Python store uploaded through the platform failed.
- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0
  - @substrat-run/kernel@0.180.0
  - @substrat-run/control-plane-client@0.6.2

## 0.179.0

### Minor Changes

- 4d7817b: A backup, a restore and a snapshot move a scope store a page at a time: a backup holds each store's pages as entries named in its manifest's `storeEntries`, a restore stages every store before it loads the scope and commits them after, and a snapshot stages the fork's stores from the source's. Backups with stores inline still restore. `PlatformScopeStores` replaces `exportStores` and `importStores` with `callStore` (a breaking change for a caller implemented outside this repo), and `ScopeBackupWriter.commit` takes `storeEntries`.
- 1784e1c: Requests can be counted and filtered by the process state they moved an entity to. The invocation line carries `processStates` (each lifecycle move as `<entityType>:<state>`, never an id), the invocation record header and the router's request datapoint (`ROUTER_REQUEST_POINT.processStates`, blob 12) carry it too, and the tenant request reads take a `state` facet. A request that made several moves is counted under each one.

### Patch Changes

- 372d13d: The control plane's routes record their registry and scope reads through the request's view, so those access rows name the person a team credential carried too.
- 994a35f: A scope store object admits each signed envelope once: the store entry spends its nonce and refuses the same envelope again (K-59).
- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0
  - @substrat-run/kernel@0.179.0
  - @substrat-run/control-plane-client@0.6.1

## 0.178.0

### Minor Changes

- 5c62ade: The scheduled directory backup reads and stores the directory a page at a time, so a directory larger than its Durable Object's memory is backed up again, and a failed copy is retried after six hours rather than on every sweep. Contracts adds `directoryDumpPage`; `HostAdmin` gains an optional `exportDirectoryPage`; `DirectoryBackupStore` replaces `put` with `begin` (a breaking change for a store implemented outside this repo) and notes attempts. Copies stored whole before this still read.
- 578b967: A team's own credential can read its lake events (`GET /tenants/:tenantId/lake/events`), with a required `since` and a window of at most 31 days ending at `until` or now, whichever is earlier; contracts adds `teamLakeEventsInput` and `LAKE_TEAM_WINDOW_DAYS`.
- dff2043: A push judges its scope stores by the driver registry of the control plane it talks to (#2813): `GET /store-drivers?vertical=` returns the registry as that vertical is judged by it, and `substrat push --store-drivers <file.json>` (also on `--check`) judges by a registry of your own.
- 251a62b: A store call body is bounded by `STORE_CALL_MAX_BYTES` (4 MiB) in the verifier both store entries share. A larger one is refused with 413 before it is read when its `Content-Length` says so, and at the limit when it does not, so a body with no `Content-Length` is no longer refused with 411. The Python entry keeps the body in JavaScript instead of copying it to Python. The router and the control plane refuse to sign a call over the limit.
- 6984d2a: A store driver answers the reserved `substrat.selfcheck` with the catalog its built runtime serves, and a release carries a canary fixture at `driver_<package>/substrat_canary.json`. The rollout canary imports that fixture, expects it exported back unchanged, and refuses a release whose runtime does not build over it or serves another catalog than its approval records. `scopeStoreRunnerContractSuite` takes the driver's whole `catalog` and holds `substrat.selfcheck` to it. `substrat store-driver upload` counts the fixture's package as the control plane does.
- 251a62b: A store driver's dump moves in pages (D-69). The reserved operations `substrat.export` and `substrat.import` are removed, and `substrat.export-page`, `substrat.stage-page`, `substrat.commit-stage` and `substrat.discard-stage` take their place. A chain of pages is one moment, told by an opaque `revision`, and the commit is the only step that changes the object. A registration declares `dumpPageMaxBytes`, the largest page its driver takes, at most `STORE_DUMP_PAGE_MAX_BYTES` (3 MiB); one served by a plane that predates it parses, and `servedStoreDriverRegistration` reads a plane's registry dropping keys it does not know. The canary loads the release's fixture (`storeCanaryFixture`, a store dump of at most `STORE_CANARY_FIXTURE_MAX_ROWS` rows) as a stage of several pages through `writeStoreDumpPages` and reads it back through `readStoreDump`. The kernel exports `readStoreDump`, `writeStoreDump`, `writeStoreDumpPages` and `storeDumpPages`; the canary and the runner suite check the new operations, and `counterScopeStoreRunner` is a paged driver.

### Patch Changes

- a2549b7: A push or a raw version publish that declares a scope store keeps its shared hold on the store driver until the version is published, so a rollout that starts meanwhile waits (409) instead of missing that vertical (#2816).
- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [dff2043]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0
  - @substrat-run/kernel@0.178.0
  - @substrat-run/control-plane-client@0.6.0

## 0.177.0

### Minor Changes

- 8ccf734: contracts: `builderTurn` and its page and detail schemas, the summary of one builder-studio turn (outcome, red gates, repairs, tokens, its range in the conversation record).
  control-plane-api: staff-only `GET /builder-turns` and `GET /builder-turns/:turnId`, relayed from the builder studio, with `listBuilderTurns`/`getBuilderTurn` on the staff client.
- 1b2892a: The control plane can read the migrations a pushed bundle registers (#2351): a `defineScopeDO` class exposes them under `REGISTERED_MIGRATIONS`, `loaderMigrationExtractor` evaluates a bundle in a Worker Loader isolate with no bindings and no network, and with the `extractMigrations` option a push whose declared migrations differ, or whose worker entry cannot be evaluated, is refused before upload. A version pushed earlier is read at its first promote. Both directories record the digest of what was read (`versionMigrationsExtracted`), and the promote review says whether its migrations were read from the bundle.
- e3f681a: A deployment can ask for an immediate poll of its scope's bindings of one provider (`/internal/connections/sync`, `syncConnections` in vertical-host) and reads what each poll did; Fortnox answers it through `pollFortnoxScope`, and `sweepFortnoxLedger` takes an optional `scopeId`.
- 90ca456: A store driver registration may name the verticals it serves and mark its erasure pending. The graph driver serves none yet, and a subject erasure that would reach a graph store refuses (501) and keeps the key. `substrat push` refuses a vertical the driver does not serve.
- 90ca456: The `graph` store driver is registered in `STORE_DRIVERS`, on D-67, which is admitted in `STORE_DRIVER_ADMITTED_ISOLATION_LIFTS`. A push that declares `driver: 'graph'` now passes `substrat push`'s check and the control plane's. No release of the driver is approved yet, so a hosted push, serve or raw version publish (`POST /verticals/:slug/versions`) that declares it is refused before anything is uploaded or published; the raw publish now puts a version's store scripts in place first, as a push does. With a driver registered, backup, wipe and erasure refuse (503) a scope whose running version cannot be told where a version of its vertical declared a store. Once a graph store holds data, never roll the control plane back below this release: an older one skips stores in backup, wipe and erasure.
- fafa51e: The event drain now prunes a scope's outbox: a row drained to the lake more than 90 days ago is deleted once every local consumer of its type has taken it, unless its type is exported to another vertical or it is its entity's newest event. History reads cover that window and older history is in the lake; a scope walk resumed below the pruned range refuses with `WatermarkPruned`, so a mirror resyncs. A consumer added later backfills only the retained window. Scopes that never drain are never pruned.
- 2d70912: A scope backup is read and stored a page at a time, so a scope past one Durable Object call can be backed up and reaped with a backup; `POST …/backups/:capturedAt/restore` restores a held backup, and the backup store seam is now `begin`, `list` and `get`, which reads a backup entry by entry.

### Patch Changes

- Updated dependencies [8ccf734]
- Updated dependencies [1b2892a]
- Updated dependencies [e3f681a]
- Updated dependencies [90ca456]
- Updated dependencies [90ca456]
- Updated dependencies [3c97959]
- Updated dependencies [fafa51e]
- Updated dependencies [0afb860]
- Updated dependencies [90ca456]
- Updated dependencies [dcaad5c]
- Updated dependencies [90ca456]
- Updated dependencies [de5ea61]
  - @substrat-run/contracts@0.177.0
  - @substrat-run/kernel@0.177.0
  - @substrat-run/control-plane-client@0.5.5

## 0.176.0

### Minor Changes

- 1e8abe0: Fortnox invoice bindings land each invoice's file on the entity the landing names, carry the balance, comment log and the rest of what a reader needs, and can read further back on their first pass with `options.firstPass`.
- 3630807: Fortnox invoice bindings can write decisions back with `options.writeback`: the sweep asks the vertical what is waiting, keeps undecided invoices from being paid, books the approved ones and adds to the comment log.
- e1ce6d8: A Fortnox ledger binding can land the year's whole SIE4 file with `options.form: 'sie'`, and keep older financial years with `options.years`.

### Patch Changes

- 1509a1b: Restoring a kept copy forward moves it a page at a time, so a kept copy of any size can be resolved.
- 94c39f8: The Python store entry refuses a request with no Content-Length (411) or a declared body over 4 MiB (413) before reading it, instead of running out of memory.
- 3630807: A scope's rebind through the connection relay keeps a declared option its binding already holds, so a Fortnox invoice landing is no longer refused as a change of kind.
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
  - @substrat-run/control-plane-client@0.5.4

## 0.175.0

### Minor Changes

- ac9be30: A request's invocation line names the lifecycle moves its operation made (`transitions`: entity, from, to). `assertTransition` takes the operation's context as an optional last argument and notes each legal move on it through the new `ctx.noteTransition`. Both scope hosts report the moves after the commit on `onEmitted`, and drop the ones a rolled-back `ctx.atomic` made. The tenant request read projects them. The work order and booking engines pass their context, so their moves are recorded.

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0
  - @substrat-run/kernel@0.175.0
  - @substrat-run/control-plane-client@0.5.3

## 0.174.0

### Minor Changes

- b40e34d: Logs Lines can be counted: `/observability/tenant-log-volume` and `/observability/tenant-log-facets` count a tenant's request lines and `ctx.log` lines by level, operation and principal kind, and `/observability/tenant-logs` takes repeated `operation` and `principalKind` filters.

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0
  - @substrat-run/control-plane-client@0.5.2
  - @substrat-run/kernel@0.174.0

## 0.173.0

### Minor Changes

- 77318c1: Requests carry a line count. `InvokeOptions.onLogLines` reports how many `ctx.log` lines a call wrote under its invocation id, including the consumers its post-commit tail ran inline, and it reports them for a failed call too. Both scope hosts report it. The invocation line carries it as `logLines` (`null` when not recorded), and the tenant request reads return it.

### Patch Changes

- 6e52001: A request's route is always the pattern that answered it: a value a handler writes into the invocation record is replaced, and `InvocationRecord.route` is read-only. An upgrade (101) response no longer carries the invocation record header, which the router cannot strip from one. The tenant request reads refuse a `path` facet value that is not a route (`<METHOD> <pattern>`).
- Updated dependencies [77318c1]
  - @substrat-run/kernel@0.173.0
  - @substrat-run/contracts@0.173.0
  - @substrat-run/control-plane-client@0.5.1

## 0.172.0

### Minor Changes

- e8e51ba: Requests can be counted and filtered by entity type. The invocation line carries `entityTypes` (the sorted distinct entity types its events were about), the invocation record header and the router's request datapoint (`ROUTER_REQUEST_POINT.entityTypes`, blob 10) carry it too, and the tenant request reads take an `entity` facet. A request touching several types is counted under each one.
- 76a1de6: The tenant request list takes a free-text `search` (operation, path, request id, or `POST /path`); the request histogram and facet counts refuse it with a `validation_failed` problem whose `reason` is `search_not_counted`.
- 279c6f3: Requests can be counted and filtered by the route that answered them, including requests that reached no operation. The invocation line carries `route` (the method and the registered route pattern, never the called path), the invocation record header and the router's request datapoint (`ROUTER_REQUEST_POINT.route`, blob 11) carry it too, and the tenant request reads take a `path` facet.
- 06c306f: control-plane-api: a scope copy of a busy source catches up on the writes it took while it was read, instead of waiting for a quiet moment
  contracts: a dump page says when it was read under the capture it was asked for (`captured`), and the capture's refusals are named (`CAPTURE_REFUSALS`)
  adapter-cloudflare: a dump page read under a capture says so
- da655bf: A scope created by `provision-sibling` now gets its owner already signed in. The provision request carries `parentScopeId`, and `IdentityDO.setPendingOwner(scopeId, owner, parentScopeId)` binds the new scope's owner seat to the login the parent scope binds to that owner. Before this change, the seat opened the 15-minute first-sign-in window, so whichever login reached the new scope first became its owner. Pass `b.parentScopeId` from your `onProvision` hook to get this. If the parent binds no login to the owner, the seat waits for a claim link and no first sign-in can take it.

### Patch Changes

- 743f077: Log `search` also matches the request id, not only the message.
- Updated dependencies [d901b9a]
- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
  - @substrat-run/control-plane-client@0.5.0
  - @substrat-run/contracts@0.172.0
  - @substrat-run/kernel@0.172.0

## 0.171.0

### Minor Changes

- e3f11a8: A paged scope copy can now catch up on the writes its source takes while it is read, so a later release can copy a busy scope without needing a quiet moment. A dump page read with `capture` opens a capture on the source and names each row by its source rowid (`rowids`). `exportDumpChanges` (`/internal/export-changes`, `exportScopeChanges`) hands over what was written since, in batches, and the final batch ends the capture at the write revision the copy is true at. `stageDumpChanges` (`/internal/stage-changes`, `stageScopeChanges`) applies a batch to the destination's stage, and `endDumpCapture` (`/internal/capture/end`, `endScopeCapture`) ends a capture whose copy stopped. A capture nobody asks for within one copy lease ends before the next write. Nothing calls these yet, and copies behave as before.

### Patch Changes

- 82c1993: A build service that drops the connection mid-build now answers 502 with a plain sentence instead of `internal error`.
- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0
  - @substrat-run/control-plane-client@0.4.2
  - @substrat-run/kernel@0.171.0

## 0.170.0

### Minor Changes

- 0bc0f4a: Add `listBindings` and the `/internal/connections/bindings` relay: a scope reads its own connections bound to it, with the last successful sweep and the last failed one in the platform's words.

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0
  - @substrat-run/control-plane-client@0.4.1
  - @substrat-run/kernel@0.170.0

## 0.169.0

### Minor Changes

- 9e6412c: `HostAdmin.revokeFromConnection` takes one key back from a live connection on one scope, the inverse of a scope-level `grantToConnection`: the scope's grant tuple goes first, then the directory record is tombstoned so no reconcile delivers it again, and the action is audited only when something changed. Hosted, the tuple is removed through the new `/internal/connector-revoke` route of the deployment serving the scope; a deployment on an older `@substrat-run/vertical-host` cannot take it, and the call refuses with `ConnectorRevokeUnsupported` without changing anything. `ConnectionInspector.unbindScope` drops a connection's binding to one scope.
- 77d504f: A scope can make, bind and unbind its own connection through the connection relay. The upsert takes `owner: 'scope'` for a provider the scope's running version lands `on-request` and whose connector opens a scope's own connection. `relayConnectionBind` and `relayConnectionUnbind` (`/internal/connections/bind` and `/unbind`) bind that connection to that scope alone, with the scope's own options validated by the connector, and take the binding and its key back again. A vertical-defined connector's routed event is handed its scope's own connection when it holds one. The kernel exports `onRequestLandingFor` and `binderOf`, `ConnectionBinder` gains `unbind`, `revokeFromConnection` takes an optional `revokedBy`, and the binding audit an optional `requestedBy`.
- fb2de85: The connection store can hold a connection owned by one scope, keyed apart from the tenant's and every other scope's, so two scopes could each hold their own connection to one account. `Connection.ownerScopeId` names the owner (`null` for a tenant-owned connection), `createConnection` takes it, `listConnections` filters by it, and `openConnection` opens a scope's own connection only when its owner is named. The connector pass never lands a scope-owned connection. Tenant-owned connections behave exactly as before, and the connection relay still makes only tenant-owned ones.

### Patch Changes

- d371c2c: A source deploy no longer keeps the submitted source in memory while the platform builds it, so a large monorepo snapshot no longer exhausts the control plane during a long build.
- Updated dependencies [3e1c96e]
- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/control-plane-client@0.4.0
  - @substrat-run/contracts@0.169.0
  - @substrat-run/kernel@0.169.0

## 0.168.0

### Minor Changes

- e34da92: A connection landing can declare `bind: 'on-request'`: the connector pass then grants and binds nothing for it, so a scope can bind its own connection with its own options. Leaving `bind` out keeps today's behaviour (`every-install`), and the permission digest of a vertical that declares no on-request landing does not move. `substrat push` now sends each module's landings with the deploy manifest, and the control plane refuses a push whose registry disagrees with them about a landing's mode.

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0
  - @substrat-run/kernel@0.168.0
  - @substrat-run/control-plane-client@0.3.19

## 0.167.1

### Patch Changes

- 34ca432: A failure's reference reuses the request id the host worker minted for the request, when it minted one, so the caller quotes one id.
  - @substrat-run/contracts@0.167.1
  - @substrat-run/kernel@0.167.1

## 0.167.0

### Minor Changes

- 280f175: - A connection binding declares the kind of data it lands, and a Fortnox binding is either a ledger or a supplier-invoice binding; one scope holds one kind, and the ledger sweep reports a supplier-invoice binding as unsupported instead of syncing it (#2706).
  - The automatic landing pass writes a Fortnox or Planima binding after it has validated the declaration, and grants the connection's permission right after (#2706).
  - A store driver registration carries its isolation basis, and every store-driver release reader takes the approved release instead of a compiled pin (#2707, #2713).
  - A mail-sending connection's verified senders are data: the control-plane API lists them (`GET …/connections/:id/senders`, and `mailSenders` on the connection's detail) and sends a test message through the connection (#2714).
  - `ControlPlaneBuilderClient.rollOutStoreDriver` documents that it rolls out an approved release (#2713).
  - The dev issuer answers a refused `/dev/token` request as `application/problem+json` (#2711).

### Patch Changes

- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0
  - @substrat-run/kernel@0.167.0
  - @substrat-run/control-plane-client@0.3.18

## 0.166.0

### Minor Changes

- 9499b29: Build releases on the platform from tenant projects stored in GitHub or Cloudflare Artifacts. CLI push and preview submit source snapshots, and builder projects use the same repository and release pipeline with pinned source and toolchain provenance.

  This changes the deploy protocol: client-built module uploads and the builder's R2 Git bundles are no longer supported. Deploy the source builder and control plane together, then update the CLI. Existing builder projects are not migrated.

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0
  - @substrat-run/control-plane-client@0.3.17
  - @substrat-run/kernel@0.166.0

## 0.165.0

### Minor Changes

- 7df34ee: Allow application owners to publish a versioned Markdown description with `substrat.concept` in package.json. The CLI includes only the explicitly selected file, bounded to 64 KiB and confined to the application directory. The control plane exposes the published snapshot using the existing owner and listed-application visibility rules.

  The dashboard's Ask assistant can query the running application's description by section, with version checks, bounded pagination, and redaction before text is split into pages. Existing releases without a published description remain supported.

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0
  - @substrat-run/control-plane-client@0.3.16
  - @substrat-run/kernel@0.165.0

## 0.164.0

### Minor Changes

- 170078f: A vertical declares only entitlement keys inside its own namespace (#2388): its bare slug and the keys the platform publishes for engines; a tenant-provisioner manager (one declaring `provisions`) may also declare plan SKUs that are not another vertical's slug. A push declaring any other key is refused with a 422, and a platform-granted key (`dashboard`, `builder`) is declarable by none. The install and grant paths read a registry row through the same rule, so a vertical pushed earlier grants nothing foreign while its published versions keep loading. `@substrat-run/contracts` exports `bareSlug`, `declarableEntitlementKey`, `grantableEntitlements`, `entitlementNamespaceRefusal`, `ENGINE_ENTITLEMENT_KEYS` and `PLATFORM_ENTITLEMENT_KEYS`. `npm create substrat` now gates the scaffold on its project name, which is the slug it is pushed under, instead of a fixed `bikeshop`.

  The control plane must deploy before the dashboard: the dashboard's install reads the grantable keys from the control plane's install catalog and no longer filters a pushed vertical's declared set itself.

- 0b19237: Promoting a version whose permission or migration digest changed now requires the review binding alongside its acknowledgement. A client that sends a bare acknowledgement receives `precondition_failed` with an instruction to upgrade to CLI 0.45.0 or later and retry with the current review. The review gate is shared by both scope hosts; no CLI floor or version negotiation is added.
- 1e5a5af: Vertical-defined connectors (D-64, proposed). A vertical can define its own connector, named `<namespace>.<name>`, and ship it with `substrat push`. The platform keeps the credential, the bindings, the connector's state and the sweep schedule, and runs the provider code in the vertical's own worker through the router, so the vertical's declared `outbound` hosts bound it. vertical-host: `defineConnectors`, `declareConnectorEvents` and `runConnectorCall` under `@substrat-run/vertical-host/connectors`; `mountPlatformSurface({ connectors })` serves `/internal/connector-probe` and `/internal/connector-call`. kernel: `ConnectionContext`, `ScopedConnectionContext` and `ConnectorRefusal`, the capability a connector is handed instead of `HostAdmin`; the connector and landing passes take `sweeperFor` / `binderFor` fallbacks. contracts: `connectionProvider` accepts one dot; the declaration, call and binding schemas; `deployManifest.connectors`, `permissionRegistry.connectors` and `pushedConnectorProblems`; the wire gate admits the router on the two connector paths. control-plane-api: the vertical connector sweeper, binder, inspector and dispatch handler, and the push routes refuse a connector grant the registry does not declare or reserves. cli: `substrat.connectors` is read, validated and pushed, and a connector's standing grants join the permission registry and its digest. router: the `ConnectorCalls` entrypoint. control-plane: the `CONNECTOR_CALLS` binding and the fallbacks at every connector lookup. dashboard: an app offers the connectors its vertical declares.

### Patch Changes

- 2ade7ea: A serve records its serving state only while the row still holds the state its upload was computed from (#2577).

  - **`expected`.** `HostAdmin.setVerticalServing` takes an optional trailing `expected`, the serving state the caller read before its upload (null: nothing served). A row whose DO class set or migration tag no longer matches it is refused `precondition_failed` (`servingRaceRefusal`) before the #2178 gate, and nothing is written: those two are what the upload's migration was diffed from. Its ref and version are not compared, so a serve recorded meanwhile that moved only those is recorded over, as before. The control-plane serve passes what it read before uploading, so a serve that changed the class set during another serve's upload is no longer overwritten by a record diffed from the state before it.
  - **The class set and tag in the compare-and-set.** The compare-and-set on the host's own read now holds the DO class set and migration tag as well as the serving ref and version. A serve of a version that adds a class and a re-serve of the old version bring the ref and version back over a grown class set, and a record diffed from before them named classes and a tag the script no longer had, so the next upload re-declared a live class under a tag the runtime refuses.
  - **No retry.** As before, a refused serve has already uploaded the serving script. The promote answers that the in-place serve failed and to promote again, no longer adding that scopes still run the previous code, which is false after the upload. When the refused serve's own upload added a class, the runtime's tag is already past the record's and a retry cannot land: the promote says so instead (`promoting again cannot land until the record is repaired`). Two overlapping serves that both change the class set end there; only serialising serves would avoid it.
  - **Version skew (adapter-cloudflare).** The ControlPlaneDO's `setVerticalServing` keeps its name. Its `expected` gains optional `doClasses` and `migrationTag`: a coordinator from before sends the ref and version alone and gets the compare-and-set it had, and a DO from before ignores the two fields, so for the rollout window the class set and tag go unchecked and nothing is weaker than before. A new method name would have failed closed only after the upload had landed.
  - **kernel.** `migratesFrom` (the `expected` check) and `servesAsFrom` / `servedFromRow` (the compare-and-set in the unit that writes), run by both adapters.
  - **contract-tests.** The case on both adapters.

- Updated dependencies [170078f]
- Updated dependencies [3225234]
- Updated dependencies [0e2bc1c]
- Updated dependencies [0b19237]
- Updated dependencies [2ade7ea]
- Updated dependencies [af79679]
- Updated dependencies [1e5a5af]
  - @substrat-run/contracts@0.164.0
  - @substrat-run/kernel@0.164.0
  - @substrat-run/control-plane-client@0.3.15

## 0.163.0

### Minor Changes

- 1a5f2e5: A manager vertical's `provision-tenant` and `set-entitlements` intents act only on a tenant its own tenant provisioned (#2564, #412 invariant 2).

  - **The check.** The tenant the payload names must carry the manager's tenant as `provisionedByTenant`. `provision-tenant` checks right after its idempotent create: a new id is created and stamped as before, and a retry of the manager's own tenant passes. An existing tenant stamped by anyone else stops before any grant, scope or instance write. `set-entitlements` checks before it reads the scope.
  - **The refusal** is `failed`, attributed `permission_denied` to the platform, with one fixed sentence that names no tenant: `the payload's tenant was not provisioned by this vertical's tenant`. For `set-entitlements` the answer is the same for a foreign tenant and a missing one. For `provision-tenant` a free id is created, and an existing tenant the manager does not own is refused.
  - **Behaviour change.** A tenant with no stamp is refused too: one created through the console, or one a manager provisioned before the stamp was recorded (#503). A manager that re-entitles or retries such a tenant now settles that intent `failed`. Staff still manage those tenants from the console, and every tenant a manager provisions from now on is stamped and stays its own.

- 2eedfee: Wire signing: the nonce store for signed calls pinned to a scope (RFC wire-signing §4, follow-on 5). A signed call that changes state and names its tenant and scope is accepted once; the same envelope sent again is refused as `replay`.

  - **kernel.** `WIRE_NONCE_DDL`: two spine tables in every scope's own storage, `_substrat_wire_nonces` (`nonce` primary key, `until_s` integer Unix seconds, indexed) and `_substrat_wire_nonce_count` (one row). `claimWireNonceIn` is the one claim both adapters make: in one transaction it purges up to `WIRE_NONCE_PURGE_BATCH` (64) rows whose window has passed, answers `false` for a claim after `until` or a nonce already held, `'full'` at `WIRE_NONCE_CAP` (180 000 live nonces), and `true` once it has recorded the nonce. `isWireNonceTable` and `isWireNonceWrite` mark the store as store-local. `WIRE_NONCE_FULL` is the cap's sentence.
  - **adapter-sqlite and adapter-cloudflare.** Both build the tables in `KERNEL_DDL` and expose `claimWireNonceLocal(tenantId, scopeId, nonce, until)`. The answer is `true` or `false`, and the store at its cap throws. On the hosted adapter the claim is a new ScopeDO method, `claimWireNonce`. It runs on the bookkeeping path, so it advances no write revision a carry fences on. On both adapters no dump carries the tables and no load takes them from one, so a load, restore, wipe or delete leaves the store empty, and a rewind leaves it as it was at the bookmark. There is no provisioned check: the call that provisions a scope spends its nonce there too.
  - **control-plane-api.** The platform's entry fills the verifier's nonce seam through the scope host the vertical registered with `mountPlatformSurface` (`platform-entry/nonce-store.ts`, `nonceStoreOf`). The seam now takes the tenant beside the scope. A bundle that registers no host, or a host from before the store, stays the `no-nonce-store` fault. A store that throws or is at its cap is the `nonce-store` fault, a 503 in every state. The readiness report adds a standing blocker on `signed-only` for the nonce store, which no record can show yet. The entry is re-emitted.
  - **contracts.** `WIRE_FAULTS` gains `unscoped`: a call that keeps nonces and names no scope, which no version's store can hold, is counted apart from a version with no store. The list only grows.
  - **contract-tests.** `wireNonceContractSuite`, run on both adapters.
  - **Version skew.** A version built before the store answers as it did: the `no-nonce-store` fault, handed on in `dual`. A call with no envelope never reaches the store. Under `signed-only`, a version without the store answers every scoped call that changes state with the fault, which is why the readiness report blocks on it.

### Patch Changes

- 60eb041: A promote judges a listed vertical's prod in the unit that moves the channel (#2565).

  - **The listing's rule, at promote.** `promoteVersion` refuses (`conflict`) to make an auto-admitted version a listed vertical's prod, with the sentence `setVerticalListed` refuses an auto-admitted prod with, now worded for both: `… a staff admit must vouch for it before it can be prod of a listed vertical`. A staff admit of that version lifts it, so rolling a listed vertical back to an older auto-admitted version now needs that admit first. Re-promoting the version prod already names is not refused while nothing else serves; if a different version serves (a failed serve), the retry would change what runs and is judged. Nothing already serving changes.
  - **`unlistedOnly`.** `promoteVersion` takes an optional `{ unlistedOnly }`, refusing (`forbidden`) any promote of a listed vertical. The control plane's promote route passes it for a builder, and keeps its own listed check, so a builder still meets the 403 before any other gate.
  - **Both read in the unit.** The vertical's `listed` and the version's admission note are read in the compare-and-set that moves the pointer, so a listing that lands while a promote is judged is seen.
  - **Version skew (adapter-cloudflare).** The ControlPlaneDO's `moveChannel` is replaced by `promoteChannel`, called through `reply`. A coordinator meeting an older DO is refused (`not a replied directory method: promoteChannel`), and an older coordinator finds no `moveChannel` on the new DO. Both write nothing.
  - **kernel.** `autoAdmittedProdRefusal` and `listedPromoteRefusal`, the two sentences.
  - **contract-tests.** The promote cases on both adapters.

- Updated dependencies [ad35e20]
- Updated dependencies [60eb041]
- Updated dependencies [2eedfee]
  - @substrat-run/kernel@0.163.0
  - @substrat-run/contracts@0.163.0
  - @substrat-run/control-plane-client@0.3.14

## 0.162.0

### Minor Changes

- 7d71f13: The wire-signing readiness report (RFC wire-signing, follow-on 4). `POST /wire-auth/readiness` reads the fleet's capability records and the fleet walk's admin rows, and lists what still blocks three rollout steps: moving an environment to `signed-only`, dropping a public key (when the body names the key, its issuer and `since`, the moment the control plane's list stopped naming it), and withdrawing the shared credential. The report is advisory and read-only. It informs the person taking the step, and no tooling enforces it yet. It calls nothing and writes nothing; its record reads leave their access-log rows. It takes a staff sign-in, and it is paged like the walk: `limit` runs from 1 to 50, and a value outside that is refused.

  A script with no record, a held record and an unverified one are listed as unknown, and every gate blocks on them. A record is trusted as current only when it was written after the last applied confirming walk began. When that walk cannot be found whole in the admin log, confirmation is unknown and blocks the move to `signed-only` and every key drop. Everything that blocks `signed-only`, except that step's standing blockers, also blocks the credential withdrawal. A script that does not carry and verify signed calls still needs the shared credential, and that includes a script given no lists under a canary or with the rollout off. While the settings are refused, the report names only the refusal, not the rollout state it hides. Every page says its answer is as of each record's recorded time, not live (`asOf`): run the confirming pass immediately before any flip or drop, and run the report after it. Every reason is a fixed sentence that names at most a setting or a vertical, never a key, a key id or a tenant.

  `@substrat-run/contracts` adds `WIRE_UNSIGNED_ROUTES`, the routes a signer leaves unsigned by design (today `POST /internal/connector-attachment-stream`), each with its method, path and reason, and `wireUnsignedRouteOf`. The report lists each of these routes as a standing blocker of `signed-only`. The control plane's signer counts a streamed call to a listed route as `skipped`, as before. A streamed call to any other route is still sent as given, but is now counted `failed` with the reason `stream-unlisted`. `@substrat-run/kernel` adds the optional `startedAt` to the walk's `WireWalkAudit`, and every `walkWireAuth` row now records when its pass began.

### Patch Changes

- Updated dependencies [3310b4d]
- Updated dependencies [7d71f13]
  - @substrat-run/kernel@0.162.0
  - @substrat-run/contracts@0.162.0
  - @substrat-run/control-plane-client@0.3.13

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

- 5279112: An attachment can be read back as a stream, so a file is never held whole on its way out (#2514, the deployment side):

  - **`ScopeAttachments.openStream(id)`** and **`ScopedConnectorConnection.openAttachmentStream(id)`**, on both adapters: `open` and `openAttachment` with the bytes as a `SizedByteStream` read from the blob store as the consumer reads it. The read permission is checked first, before the store is touched, and an unknown id is `null`, as before. The buffered methods are unchanged.
  - **The integrity check moves to the stream.** The length is the record's `size`; a stored object of another size is refused before a byte is read. The sha256 is checked as the bytes pass, and the chunk that completes the file is held back until the digest matches: a mismatch, a short object or a long one errors the stream instead, so a consumer that has received all `size` bytes has received bytes that matched the record. The held-back chunk is at most 1 MiB (`VERIFIED_STREAM_CHUNK_MAX_BYTES`). New kernel exports: `verifiedStream`, `openAttachmentByteStream`, `bytesStream`, `OpenedAttachmentStream`.
  - **`TenantBlobStore.getStream?`**, optional: R2 hands back the object's own body, the pure adapter reads the file 64 KiB at a time. A store without it is read with `get` and handed on as a stream.
  - **`GET /internal/connector-attachment/:id` streams** when the host has `connectorAttachmentOpenStreamLocal` (the Cloudflare host does): same path, same shape, sent at the record's size, so a body cut short by a mismatch is an error at the reader, never a shorter file. A reader that buffers, the platform's client as it stands, reads it unchanged, and a host without the method is answered from the buffered read.
  - **`VerticalClient.connectorOpenAttachment` holds what it reads to the record.** A body that breaks off, which is how a streaming deployment refuses bytes that do not match, is a `ControlPlaneError` 502 with code `internal` ("failed its integrity check"), never a bare network error. So is a whole body whose length or sha256 is not the record's.
  - **`ConnectorDelegation.openAttachmentStream?`**, optional for older embedders: without it a streamed open falls back to `openAttachment` and hands the buffer on as a stream.

  No new route, so a deployment built before this keeps answering the read in full; nothing has to be re-pushed for it to keep working. The request is a GET with no body, so the wire signer binds it whole and it is not on the `signed-only` flip gate's list.

- 91a5ea1: The platform reads an attachment back from a vertical's deployment as a stream, so a hosted connector never holds the whole file (#2514, the platform side):

  - **`VerticalClient.connectorOpenAttachmentStream`**: `connectorOpenAttachment` on the same route, with the bytes handed on as they come off the response. They are held to the record in the response header: its size, and its sha256 checked as they pass, with the last chunk held back until the digest matches. A body that breaks off, runs short or long, or does not match errors the stream with a `ControlPlaneError` 502 (`code: 'internal'`), the refusal the buffered read gives. A deployment built before streamed reads answers the same route in full, and the stream is held to the same checks.
  - **What a stream error means**: such a refusal can land after every chunk but the held-back last one, so it ends in `STREAMED_ATTACHMENT_UNVERIFIED` ("the bytes delivered before this error are a prefix of an unverified file: discard them…"), never "nothing was read".
  - **Time**: `deadlineFetch`'s bounds. The call's timeout runs until the caller's first read of the stream; from then, the body errors after `STREAM_IDLE_TIMEOUT_MS` without a byte, or `STREAM_MAX_DURATION_MS` in all. A deployment too slow to answer at all, or to keep sending, is a `ControlPlaneError` 504 (`code: 'unavailable'`). The bounds are set with `VerticalClientOptions.attachmentStream`; each must be a whole number of milliseconds up to an hour, and anything else is refused in words before a request is sent.
  - **The control plane's connector delegation** has `openAttachmentStream`, so `conn.openAttachmentStream` in a hosted dispatch streams end to end.
  - **`runtimeSha256()`** (kernel): what makes the runtime's own running SHA-256 where it has one (workerd's `crypto.DigestStream`), `undefined` elsewhere. The client checks streams with it by default, and makes a digest only once there is a body to check. `VerticalClientOptions.attachmentStream.sha256` supplies one where the runtime has none. The Cloudflare adapter's `workerdSha256` is now built on it.

- 5d2db6c: The table page and the SQL console refuse a scope the deployment does not hold (#2563), as the other introspection reads do (#2544): `conflict` with the shared sentence, not an empty answer, and on Cloudflare the one call into the scope's object is refused inside it, with nothing stored for a scope that is gone.

  - adapter-cloudflare, adapter-sqlite: `introspectScopeTable` and `introspectScopeQuery` are guarded (Cloudflare: the single-call `introspectTableIfHeld` / `introspectQueryIfHeld`; SQLite gains both, refused from the directory). The carry's read of a wiped copy's tombstone is `readTombstoneTable`, which is not guarded.
  - vertical-host: `GET /internal/tables/:table` guards when `held=1` (strictly that value) and reads as before without it; `POST /internal/query` is guarded. A control plane that predates the flag keeps working against this vertical.
  - control-plane-api: `VerticalClient.readScopeTable` sends `held=1`; the new `readTombstoneTable` sends nothing and is what the carry and the copy cleanup call. A vertical that predates the flag ignores it.
  - contract-tests: `introspectionReadsContractSuite` covers the table page and the console.

- 9f67833: `GET /observability/tenant-logs` now says what `GET /observability/logs` says: `x-substrat-logs-incomplete: 1` beside the list when a page the backend returned full lost a line to the platform's own filtering (the wire-signing line) and so may be missing lines behind the cut. The body is unchanged. `ObservabilityReader.tenantLogs` answers `{ events, incomplete }` like `recentLogs`, which a reader that implements the seam must now do; the Cloudflare reader sets `incomplete` only for this tenant's own pages (a request's per-invocation page keeps the slot the filtered line took, so a single wire line leaves it whole).
- 81a07aa: The fleet walk (RFC wire-signing, follow-on 4) is refused while the control plane's settings are. When `WIRE_KEYS_ROLLOUT` does not parse, or a public key list does not load, every pass of `POST /wire-auth/walk` answers 409 before it walks anything, dry or applied. Its `walkWireAuth` row carries the new `refused` field (the setting and the problem, never a key). Refused settings give every script nothing, and an applied pass would otherwise have written that as a fleet-wide withdrawal. A script never acts on refused settings during a pass either.

  A hold keeps the first `WALK_HOLD_BINDINGS_MAX` (64) binding names that differed and counts the rest in the new `walkHold.more`. A hold write that fails is tried once more; when it still fails, the script's failure says the hold could not be written. A pass's cursor now takes any version id after the vertical (the publish route takes any id), so a pass that ends on such a version answers a cursor the next pass accepts. The serving script's position is `<slug>|`.

- 14ce171: The fleet walk (RFC wire-signing, follow-on 4): a key listed, rotated, dropped or withdrawn now reaches every deployed script, not only the ones an upload happens to reach. A version's own script, the one a preview is routed to, is uploaded once at its push, and until now nothing rewrote its key lists.

  `@substrat-run/control-plane-api` adds `POST /wire-auth/walk`. It brings each script the registry names (each vertical's serving script and every version's own script) to what the control plane's settings give now: both public key lists, the script's own name and `dual`, or none of them. It changes only those four settings, through the runtime's script-settings endpoint (`createWfpWireSettingsApi`, passed as the new `wireSettings` option), without uploading the script again. Every other binding goes back as it was read, and a secret is never read or sent. The walk is run by a person: it takes a staff sign-in, never a service token, and does a dry run unless the body says `apply: true`. Each pass walks at most `limit` scripts and answers the cursor the next one starts from. A script whose record already says it carries what is given is not read, so where the rollout was never set a pass makes no call to the runtime; a confirming pass (`confirm: true`) reads every recorded script instead, and ends every walk before a key is dropped. A script with no record is read back first: one that runs without the platform's entry is skipped (`no-entry`), never given lists or recorded as verifying. One script's failure is recorded as an operational failure (`wire-walk`) when the pass applies, and the pass goes on; a dry run files nothing and releases nothing, and a vertical deleted since it was listed is passed over. When the read after an update differs, or the served version moved under it, the script is held. Its record carries `walkHold`, naming the bindings that differed, never a value, and stating only what is so: the record as it stands when the hold is written, or for a script with no record a new `withheld: 'unverified'` that claims no lists. A script the walk wrote and could not confirm is never left without a hold. Later passes leave it alone until a person names it in `release` or an upload of it writes a fresh record. The walk is not to be run while a push or promote of the same vertical is in flight. `wireUploadGiven` and `wireEntryOf` split `wireUploadFor`, so a walked script and an uploaded one are given the same.

  `@substrat-run/contracts` adds the record's optional `walkHold`, the `unverified` reason (only beside a hold), and the `walkWireAuth` admin action. `@substrat-run/kernel` adds the optional `HostAdmin.recordWireWalk`, which writes one `walkWireAuth` row per pass, and its `WireWalkAudit` entry. A capability record is now written only for a vertical the registry holds: `recordWireAuth` refuses any other slug as `not_found`, in the same directory transaction as the write, so a later registrant of a slug never reads a record of an upload made before it held the slug. Every upload records after its vertical is registered, so this refuses only a write that raced the vertical's delete, and the uploader reports that as its operational failure. Both adapters implement it, and `@substrat-run/contract-tests` holds them to it, a directory restore included. The dashboard's admin log reads the new action as "walked wire auth".

### Patch Changes

- 1e7e16e: The introspection reads a vertical makes by scope id alone refuse a scope the deployment does not hold (#2544), as the size reads do (#2541). Reaped, never provisioned here, or carried away: `conflict` with the shared sentence, not an empty answer.

  - adapter-cloudflare: the scope object answers each read as `…IfHeld`, the held check and the read in one call. Covers the event reads (`facetEventsLocal`, `eventEffectsLocal`, `invocationEventsLocal`, `deadLettersLocal`, `eventCauseLocal`, `entityHistoryLocal`, `lifecycleFlowLocal`, `operationSeriesLocal`), `appliedMigrationsLocal`, `migrationBookmarksLocal`, `introspectScopeTables`, `undrainedEventsLocal` and `redrainCountLocal`.
  - adapter-sqlite: the same `*Local` verbs, refused from the directory before any store file is opened, so a gone scope never gets one. `queryScope` and `readScopeTable` share their bodies with these verbs and record exactly what they did.
  - contract-tests: `introspectionReadsContractSuite` (a case per read: held, reaped, never provisioned), and `TEST_LIFECYCLE`.
  - kernel: `ScopeNotHeld`, and `EventDrainReport.notHeld`. An active scope its deployment does not hold is counted by the Tier-2 event drain and said in the sweep's log line; it is no longer an `errors` entry, so the failure digest does not mail it on every tick. It is filed as one staff ops-failure (no tenant), and again only after a week without one. A scope reaped or archived since the listing, or re-pointed by a carry under the read, is nothing to ship rather than a fault (`notHeldIsBenign`). This differs from the storage gauge (#2549), which records an active scope its deployment does not hold as that scope's error: a failed size read is that day's reading, while a drain that cannot read is a standing condition with nothing to retry.
  - control-plane-api: a scope's health answers 200 for an active scope its deployment does not hold, with `roleCount: 0` and `roleProjectionEmpty: true`, rather than refusing the route.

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
  - @substrat-run/control-plane-client@0.3.12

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

- 763957c: The buffered connector upload is held to a size bound before it is buffered (#2538):

  - **A buffered bound.** `CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES` (16 MiB) is the most a buffered connector upload may carry. It is lower than the stream route's 95 MiB on purpose: that one is a request-size limit, this one a memory limit, since a buffered file is resident several times over at once. The 95 MiB bound stays for streamed uploads.
  - **The multipart route.** `POST /internal/connector-attachment` refuses a `Content-Length` over 16 MiB plus a 16 KiB multipart envelope (`CONNECTOR_ATTACHMENT_MULTIPART_ENVELOPE_BYTES`) with a `413` before it buffers anything. A body with no `Content-Length`, or one that understates it, is cut off at the same count while it is read, and a file part over 16 MiB is refused once parsed. Until now the route read a body of any size into the worker's memory.
  - **The client.** `VerticalClient.connectorUploadAttachment` refuses a buffer over 16 MiB with a `413` and sends nothing.
  - **The sentences.** Each `413` says to use the streaming upload above 16 MiB. The body-level refusals name the request body, not the attachment (`connectorAttachmentBodyRefusal`); the file part and the client use `connectorAttachmentBufferedRefusal`; the stream route's sentence is unchanged.
  - **Connectors.** `connectorUploadBody` (kernel) hands a connector's bytes to an upload as the buffer up to the bound and as a sized stream above it. The Microsoft 365 file sync (files up to 50 MiB) and the Scrive sealed PDF use it, so a file over 16 MiB keeps landing by the streamed route.

  Rollout: on a deployment that predates the streamed route (#2498), a 16–95 MiB upload has no working path until the vertical is re-pushed: the client refuses a buffer that large, and the stream route answers 501 "redeploy". Until then the Microsoft 365 sync holds such a file without its bytes, reports it (`skipped` on the sync result, naming the item, and in its held state), carries on with the rest of the pass, and tries the file again when the drive next presents it. Any other upload failure still stops the pass and retries the page, as before.

  A multipart upload over 16 MiB, which the route accepted until now, is refused. Use a streamed body for a file that large.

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

- a06e284: The vertical-side size reads refuse a scope the deployment does not hold (#2541). `/internal/database-size` and `/internal/attachment-size` take a scope id and nothing else, and addressed the scope's storage without asking whether this deployment still held it. For a scope that was reaped, or never provisioned here, that woke an empty storage object and read it as zero. A scope this deployment does not hold, or holds only as a copy a carry wiped, is now refused `conflict` on both reads, and the storage gauge no longer reads it as a size of 0: it skips a scope the directory has since reaped or archived (or no longer has), and records every other status as that scope's error.

  - kernel: `scopeNotHeldRefusal`, the one sentence both adapters refuse with.
  - adapter-cloudflare: the scope DO answers `databaseSizeIfHeld` / `attachmentBytesIfHeld`, the held check and the read in ONE call (a reap or wipe cannot land between them), read without migrating, and `databaseSizeLocal` / `attachmentSizeLocal` make that one call. A wiped carried copy, which used to read 0, is refused, and so is a reaped scope's tombstone.
  - adapter-sqlite: `databaseSizeLocal` / `attachmentSizeLocal`, the same two reads by scope id, refused from the directory (read once) before any store is opened; a scope with no store open or on disk is refused as the Cloudflare host's empty object is. A vertical on this host used to answer these two routes `501` (the host had no read); it now answers the size. The `501` was the "cannot read" answer the client already treats as unsupported (`StorageReadUnsupported`), and nothing pins it for a host that can.
  - contract-tests: `sizeReadsContractSuite`, run against both adapters: a reaped scope, an id nothing provisioned, and a scope reaped between a listing and its read.
  - control-plane-api: `isScopeNotHeld`, which recognises that 409, and `notHeldIsBenign`, the one rule for what to do with it: benign only when the directory, read now, says the scope is `reaped`, `archived` or absent (listed, then reaped). Every other status (`provisioning`, `active`, `suspended`, `archiving`) holds a store, so "not held" there stays an error, and a directory read that fails stays an error rather than a skip. The storage gauge skips on benign; the on-demand storage page reads 0, so that tenant's page can still be `complete`.

  On Cloudflare a read is still addressed to the scope's object, which is constructed if it does not exist, so a refused read can leave an empty object (no receipt, no rows) that the next refusal finds the same. No wire contract changes: the routes take the same query and answer the same bytes. The only new answer is a `409` where a size used to be read from an empty store.

- 8a979fb: The staff client can read what `GET /observability/logs` says beside its list. `ControlPlaneStaffClient.recentLogsRead` answers `{ events, incomplete }`: `incomplete` is `true` exactly when the plane set `x-substrat-logs-incomplete: 1`, meaning the page may be incomplete or missing newer lines. `recentLogs` is unchanged and still answers the bare list. The browser entry now also exports `LOGS_INCOMPLETE_HEADER` and the new `logsIncompleteOf` (whether a response's headers carry it with the value `1`, the one reading a client should use), and the type `RecentLogsRead`; the root entry re-exports them all.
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

- 5f75359: The router and the control plane can sign what they send a deployed vertical (RFC wire-signing, step 2, the signers). Each is off until its own `WIRE_SIGN` setting is exactly `on`, and off it sends exactly what it sent before. On, the router puts a `route` envelope beside the legacy headers on every request it dispatches to a deployment, and a router `call` envelope on every peer invocation; the control plane puts a `call` envelope on every call it makes to a deployment. Each attempt is signed afresh. A signer whose key is missing or will not import never fails a request: it goes with its legacy headers, and the signer's log line says why, never the key. A call whose body is streamed (the connector attachment upload's streamed route) is not signed in this version: it goes with its legacy header, its body unread, counted `skipped`. No deployment is given key lists yet, so an envelope is carried and ignored, and every deployed vertical is served as before.

  `@substrat-run/contracts/wire-signing` gains `wireSignerOf` (a signer's whole decision: `null` while its flag is off; on, sign each request or hand it back whole with the reason it could not), `signWireRequest` (a fresh envelope on a request about to be sent, every other header kept, a call's exact body bound), `wireSigningOn` (the `sign` flag's one reading), `wireSigningKeyOf` (a signer's key, imported once per isolate), and `WIRE_UNSIGNED_HEADERS` with `wireUnsignedHeadersOf`: the field-coverage sample and a peer call's parent request id, listed by name as carrying no authority. It also gains `WireClaimsError`, which the encoder now throws for the claims it refuses (`canonicalWireEnvelope`, `signWireEnvelope`): a subclass of `Error` with the messages unchanged. A signer counts only that refusal as reason `claims`, and any other failure, a body that cannot be read included, as `error`. When an envelope alone admits a request, the platform's entry now hands each of these on, on its own kind of request and only when its value passes its reader's own check, and still drops every other unsigned `x-substrat-*` header.

  `@substrat-run/control-plane-api` gains `platformSignedFetch`: the `fetch` a `VerticalClient` for one deployment is given, which is the caller's own while the flag is off and signs every call for that deployment while it is on.

  The key tool gains the wire's two issuers as `pnpm wire-keys`, with a standby key per issuer (runbook `secrets/wire-keys.md`). Its `rotate --drop` refuses to print a list that would leave the key in use with no standby beside it, unless `--without-standby` is passed.

- bc629db: The control plane's uploads can give a deployed vertical what its entry needs to verify a signed envelope (RFC wire-signing, step 2, the uploader). Both uploads, a version's push and the in-place serve a promote does, give the script they go to the router's and the control plane's public key lists, its own name and the state `dual`, as plain configuration each upload rewrites, but only the deployments the control plane's new `WIRE_KEYS_ROLLOUT` setting names: none while it is unset or `off`, one vertical's as a canary (`canary:<vertical>`), or every one (`fleet`). A setting it cannot read gives none and says why in the error log. The lists are checked before they are given, by the function the entry loads them with, and lists it would refuse are not given; the log names the problem, never a key. No upload gives a state other than `dual`. Unset, every upload is exactly what it was before.

  Every upload also records what it gave, or why it gave nothing: the capability record a readiness report will read (RFC §7). `@substrat-run/contracts` gains `wireUploadSettings` and `WIRE_UPLOAD_STATE` on its `wire-signing` subpath, and the `wireAuthRecord` and `deploymentWireAuth` schemas and the `recordWireAuth` admin action. `@substrat-run/kernel` gains the optional `HostAdmin.recordWireAuth` (audited) and `listWireAuth` (access-logged, a page at a time by script name with the `ListPage` convention), with the directory table both adapters build (`DEPLOYMENT_WIRE_AUTH_DDL`); a vertical's records are removed with it. Both adapters implement them, and `@substrat-run/contract-tests` holds them to one contract, including a refused write or admin row rolling the record back. `@substrat-run/control-plane-api`'s `createControlPlaneApi` takes the settings as `wireUpload`.

### Patch Changes

- f0b5904: A stored attachment can always be read back through the connector attachment route (#2519). A filename with a character outside Latin-1 (an en dash, an accented capital, an emoji) or a content type a header refuses made the route throw, so a file both upload routes had accepted could not be read by a connector. The record header is now printable ASCII (non-ASCII characters are `\uXXXX` escapes in the same JSON, so a client that predates this change parses it unchanged), and the response's own `content-type` falls back to `application/octet-stream` when the stored type is not header-safe. The client reads the content type from the record, which carries the stored value exactly.

  **New refusals, at every door that stores an attachment.** An upload is now judged by one schema, `attachmentUploadFields` (with its bounds in `ATTACHMENT_FIELD_MAX`, both in `@substrat-run/contracts`), and refused before a byte is written when its filename is over 512 UTF-16 units, its content type over 255, its entity type over 128, its entity id over 255 or its creator over 128. The connector upload routes (multipart and streamed) answer 400 naming the field. These bounds keep the record a read-back carries under 8.2 KiB; a 400-character path still stores. `attachmentRecord` itself is not bounded, so a row stored before these bounds still parses and reads back.

  A record already stored with a string long enough to push the read-back header past 10 KiB is read back with every string brought to its bound: a filename, entity type, entity id or creator is cut and ends in `…`, and a content type over 255 is sent as `application/octet-stream`, both in the record and as the response's own `content-type`. A creator that is a JSON actor and is cut stops being parseable JSON: the `…` at its end marks it. The bytes, size, sha256, visibility and dates are exact, and a record that fits the header is sent as stored. Nothing stored is rewritten. A stored row that does not parse as an attachment record is now answered as a server error (500), not a 400. An upload link's entity is bounded the same way at the mint, so a link no redemption could use is refused to the minter.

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

- 5554dad: A purge schedule whose first entity is refused only because purges run earlier in the same scheduled sweep filled the scope's pending-request cap now retries on the next sweep instead of waiting its whole cadence (#2517). Nothing drains a scope between its schedules within a sweep, across modules too, so that refusal came from the sweep's own queue, yet it was recorded as a failed run. The pass now tries nothing, leaves the lap as it was and keeps the schedule due. Its run is reported as deferred: counted in the new `ScheduleRunReport.deferred` and the sweep reports' `schedules.deferred`, and as `skipped`, never `fired`. Only purges count: a queue filled by an ordinary schedule, or by any other traffic, still fails the first entity as before, so a head is deferred only while the purges ahead of it keep committing requests, and one that can never fit fails on the first sweep where they do not. Additive only: `runDueSchedules` takes an optional fourth argument (`ScheduleTick`, the earlier modules' `purgeRequests`), which both sweepers now pass, the report carries `purgeRequests`, and the Durable Object's `runPurgeSweep` takes an optional trailing argument that an older scope ignores, failing such a head as before.
- ecbed6e: An empty vertical slug was accepted at provisioning and then failed to parse when scopes were listed, and so were an empty kind and an empty name. Provisioning now takes the vertical a caller names in the registry's grammar (`verticalSlug`: lowercase letters, digits and hyphens, optionally prefixed by an owner slug and one `/`) and refuses anything else, an empty or whitespace-only string included; it refuses an empty or whitespace-only `kind` or `name` too, which used to be stored as given (an absent one still takes its default, and a value is stored as sent, not trimmed). Each refusal is `validation_failed` naming its field. The rules are held in `resolveScopeRecord`, which both adapters' `provisionScope` call, and at the edges that feed it: the `POST /scopes` body, the tenant-provisioner payload (`provisionTenantPayload.instance.vertical` and `.name`) and the sibling payload (`provisionSiblingPayload.name`). One new contracts schema, `scopeText`, is the kind and name rule in every one of those places. A null or absent vertical still means no vertical.

  A copy is not a caller naming a vertical: `ProvisionScopeInput.verticalSource` is `'input'` by default, and `'copy'` on the paths that re-provision with an existing scope's own stored vertical (a snapshot, in both adapters' `snapshotScope` and the snapshot route, and a sibling scope). A copy takes that stored value as the directory reads it (non-empty), so a scope stored before the grammar was held here, with a vertical such as `Todo`, is still snapshotted and given siblings as before. No request body carries `verticalSource`.

  A `provision-tenant` or `provision-sibling` platform request whose input cannot be provisioned is now settled `failed` at once, attributed `validation_failed`, instead of being retried each pass up to the attempt ceiling: a payload that does not parse (the fields named; both payloads now also name their `owner` as a principal id), and an input the provisioning would refuse. Each handler checks its whole input in one step before it writes anything (for `provision-tenant` the tenant and scope ids, the tenant it would create and the scope it would provision, after its capability check; for `provision-sibling` its scope id, slug and name), so such a request creates no tenant, grants nothing and leaves no scope row. Only that check's refusal is terminal: once a handler has begun writing, a throw is classified as before (a vertical's refusal transient, anything else pending), so the next pass finishes what was started.

  One directory row that does not read as a scope no longer stops a `runPlatformSweep` pass. `HostAdmin.listScopesReadable` is a new optional read that answers `listScopes`'s rows, except that a row which does not parse is returned in `unreadable` by its ids and the names of the fields that failed. Both adapters implement it through the kernel's new `readableScopes`. The sweep reads the directory through it, steps over such a row in every phase (the connector landing step and the router-kicked cross-vertical run included), and names it once per pass in `errors` as `scope-row` (at most twenty, then one line saying there are more). `listScopes` itself is unchanged and stays strict, and so does the default tenant reap, which clears the tenant's directory afterwards. An archived scope whose row does not read is therefore stepped over by the archived-scope reap and stays archived, named once per pass, until its row is corrected. `reconcilePendingHostnames` reads the dead scopes the same way: such a row still counts as dead, its hostnames are orphaned, and it is named in the result's `unreadableScopes` with its tenant, at most `UNREADABLE_SCOPE_ROWS_NAMED` (the sweep's cap, now exported) with the rest counted in `unreadableScopesUnnamed`. `unreadableScopeRowContractSuite` and `storedVerticalCopyContractSuite` hold both adapters to this.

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
  - @substrat-run/control-plane-client@0.3.11

## 0.159.0

### Patch Changes

- 6aad0fb: Record bounded, credential-free authentication checks on request invocation logs. Bearer verification distinguishes invalid issuer/audience, expiry, signature, discovery/key failures and app/delegation policy refusals; MCP records caller-resolution outcomes and early refusal problem codes. Request details show these checks, including a verified token followed by a caller refusal. Authentication responses and admission policy are unchanged.

  Upgrade and re-push a vertical with the updated auth and host packages to produce the diagnostics. Older lines remain readable and do not imply authentication succeeded.

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0
  - @substrat-run/kernel@0.159.0
  - @substrat-run/control-plane-client@0.3.10

## 0.158.0

### Patch Changes

- @substrat-run/contracts@0.158.0
- @substrat-run/kernel@0.158.0
- @substrat-run/control-plane-client@0.3.9

## 0.157.0

### Minor Changes

- d0af665: Let a vertical's owning team enable or disable transactional email in the dashboard under Settings → Permissions. Check app-management access before changes and registry ownership at the control plane; retain staff overrides and keep deploys from changing the grant. Explain the dashboard action when email delivery is refused.

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0
  - @substrat-run/control-plane-client@0.3.8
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

- 55a4dae: Keep a preview deadline alive during a background copy only while every entry of the same move is pending, unclaimed, inside its lease, and the deadline still matches the poll's read. Overlapping polls now produce one expiry update and audit entry, and a delayed poll cannot renew a failed fork after its move is settled. Add the required HostAdmin method for hosts implementing this conditional update.
- 1344288: Carry each loaded module's permission and owner-grant declarations in the deploy manifest. At publish, the control plane derives the registry's key rows from those declarations and refuses disagreements in keys, descriptions, declaring modules or holder marks (#2446, step 1). Module owner grants are checked against reserved keys too.

  The field is optional so manifests from older CLIs remain accepted without this consistency check. The declarations are supplied by the builder. A later step will verify known engine manifests; third-party modules remain author-asserted.

### Patch Changes

- b9c526f: Keep a destination's single staged copy owned by the first carry until it finishes or expires. A concurrent carry of the same preview version receives the running copy's progress, or a retryable refusal while that copy starts. Discard names only its own stage, and a stage left after the copy's deadline and leases can be reclaimed.
- 741fb2e: Kick the existing per-scope platform drain after a hosted scope sweeper pass enqueues platform requests. Coalesce schedules to one best-effort kick per scope per pass; the periodic sweep remains the backstop.
- Updated dependencies [8bbf7e9]
- Updated dependencies [c5052f9]
- Updated dependencies [55a4dae]
- Updated dependencies [1344288]
  - @substrat-run/kernel@0.156.0
  - @substrat-run/contracts@0.156.0
  - @substrat-run/control-plane-client@0.3.7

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
  - @substrat-run/control-plane-client@0.3.6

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

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0
  - @substrat-run/kernel@0.154.0
  - @substrat-run/control-plane-client@0.3.5

## 0.153.0

### Patch Changes

- b31e047: Binding a custom domain whose Cloudflare custom hostname already exists in the SaaS zone (for example, one left behind by an earlier unbind) no longer fails with "Duplicate custom hostname found". The existing hostname is adopted, so **Check again** repairs a domain stuck in that state.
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
  - @substrat-run/control-plane-client@0.3.4

## 0.152.0

### Patch Changes

- 38ce88d: A per-PR preview of an app that signs in at one of its team's auth servers now has its MCP endpoint registered there as well. An MCP client pointed at `https://<app>--<tag>.<base>/api/mcp` gets a login page instead of `invalid_target`.

  **Registration.** `wirePreviewAuth` registers the preview's endpoints at the auth server that minted the preview's client:

  - It does so once that client is delivered and the preview is still bound to this push's version.
  - It uses the same `substrat:resources:<scope id>` delivery through the auth server's `/internal/configure` that the dashboard makes at install, keyed by the preview's scope id. The app's own registration is never read or written.
  - The set is one endpoint per hostname the directory says the preview actively holds at that moment, and never a hostname it no longer holds. Every push sends the same set again, which changes nothing.
  - A transient failure is retried like the delivery beside it. The new optional `PreviewAuthDeps.retry` carries the retry, and the API's preview routes pass their own.
  - A registration that still fails does not fail the create. The `wired` answer's `note` names the registered endpoints, or says they could not be registered.

  **Reap.** `retireClientsOfReapedScope` now archives the preview before it touches any auth server, and a push reads anything but `active` as gone. A reap that keeps the row until its last step can therefore no longer race a push into leaving a client or a registration behind. `PreviewAuthDeps.admin` now needs `archiveScope` and `resolveHostname`. A reap that fails after the archive leaves an archived preview, and the reap's retry finishes it.

  Every door that reaps a preview fork now runs that step. That includes the generic `DELETE /tenants/:tenantId/scopes/:scopeId`, which backs the console's Prune and Retire and the dashboard's Retire, and the staff `POST …/reap`. Before, both deleted the fork without asking any auth server.

  `retireAllPreviewClients` then clears the preview's registration and retires its clients, in that order, at every auth server of the tenant:

  - A deployment that takes no delivery is skipped for the clear, and one that predates preview clients is skipped for the retire.
  - Any other failure throws, so the reap keeps the preview for its retry.

  **A push that finds its preview reaped mid-flight** removes what it wrote itself, including a push whose last attempt ran out. Its steps run in this order: clear the registration, hand back any row (below), retire the client.

  - Each step runs whatever the others did, except one rule: when the clear fails, the client is kept, so the registration never outlives it.
  - A step that fails makes the push answer 502, which records an ops failure, instead of reporting `superseded`. The message names each step that failed.

  A last attempt whose preview a newer push re-bound answers `superseded`, as the loop does, rather than reporting no working login.

  **The hand-back.** The auth server moves a row to whichever key delivered it last. So such a push may have moved a newer same-tag preview's row onto its own key. Its removal then hands that row back: the preview of the same app that now holds the hostname gets its own whole set again, under its own key. The push then checks that preview again, and clears its key once more if it was reaped while the hand-back was in flight.

  **Unchanged:** external issuers, ambiguous or unreachable auth servers, and clean-room previews. Nothing is registered for them.

- Updated dependencies [482e9b7]
  - @substrat-run/contracts@0.152.0
  - @substrat-run/control-plane-client@0.3.3
  - @substrat-run/kernel@0.152.0

## 0.151.0

### Patch Changes

- f614b00: Prepares the graph store driver's registration. No store driver is registered yet, so a push that declares `driver: 'graph'` is still refused with "declares driver 'graph', which is not registered".

  `assertScopeStoresRegistered`, `assertDeclaredScopeStores` and `assertSandboxContract` take the registry they judge against, `STORE_DRIVERS` when none is passed, and the control plane's deploy route and both uploads read its `storeDrivers` option.

  Once a driver is registered, a scope whose running version cannot be named, or whose manifest cannot be read, answers 503 before a backup, a full export, a snapshot, a reap, a restore, a subject erasure, the storage gauge or a sweep's wipe only where a version of its vertical has declared a store. A scope of a vertical that never declared one proceeds as it did before stores, and a vertical whose declarations cannot be read still refuses.

- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
- Updated dependencies [a00c87a]
  - @substrat-run/contracts@0.151.0
  - @substrat-run/kernel@0.151.0
  - @substrat-run/control-plane-client@0.3.2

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
  - @substrat-run/control-plane-client@0.3.1

## 0.149.0

### Minor Changes

- e550dec: An invocation line names the outbound `fetch` calls a request made: the host, the path, the method, the status, how long the response took, when in the request the call started, and how it ended (`ok`, `http-error`, `refused`, `timeout`, `aborted`, `failed`). The vertical passes nothing. The platform entry puts a recorder in front of `fetch` on the first request and records each call made while a request is running. Outside a request the call goes straight to the runtime. Inside one, the arguments, the body stream and the signal are passed on untouched, and the runtime's own response or error comes back. A fault in the recorder never fails the call.

  A call the platform's egress policy refused is recorded as `refused`, read from `x-substrat-egress: refused`, so it no longer reads like the destination's own 403. Headers, bodies, query strings, fragments and userinfo are never recorded. The path is redacted by default: a segment of at most 40 characters is kept only when it is lowercase words (at most 4 parts, each at most 16 letters, joined by `-` or `_`, optionally with a short file extension), an integer of at most 10 digits, or a version token such as `v1`. Every other segment, every UUID and ULID among them, is written `[redacted]`. The host is always written. A failed call names its error's class, never its message. The first 16 calls are named and the rest counted in `outboundCallsDropped`. Calls made inside a Durable Object, after the response, or through a `fetch` reference saved while the bundle loaded are not recorded. The egress worker strips `x-substrat-egress` from every answer it passes through, and a call is `refused` only on a 403 carrying exactly `refused`, so a destination cannot make its own answer read as the platform's.

  The control plane's request record carries `outboundCalls` and `outboundCallsDropped`, read by `outboundCallsOf`, which the browser entry exports too. The dashboard's request panel lists the calls and draws each one on the timeline.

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
  - @substrat-run/control-plane-client@0.3.0

## 0.148.0

### Minor Changes

- c4a0352: An operation can mint a single-use, short-lived upload URL for one attachment on one entity, so a caller with no session (an MCP client's shell, a `curl`) uploads a file without sending base64 through a tool call. An `attachmentTargets` entry opts in with `uploadLinks: { maxBytes, contentTypes? }` (at most 25 MiB; absent, a mint is refused), and `ctx.attachments.mintUploadUrl({ entity, filename?, maxBytes?, ttlSeconds?, visibility? })` returns `{ id, secret, path, expiresAt, maxBytes, filename }`. It checks the target's `writePermission` on the entity as the caller, for a principal only, and lives ten minutes by default and an hour at most. `ctx.attachments.revokeUploadLink` and `ctx.attachments.uploadLinks` take a link back and list them, never with the secret.

  `mountUploadLinkRedeem` from `@substrat-run/vertical-host` mounts `PUT`/`POST /api/attachment-uploads/:entityType/:entityId/:secret`. It reads the body under the link's size, decides the media type (the request's, else the extension, else the bytes; PDF, PNG, JPEG and GIF must match their bytes) and hands it to `ScopeHost.redeemUploadLink`, which writes it through the ordinary attachment write: bytes first, then the row and `attachment.added` in one transaction, authored by the principal who minted the link and checked against the target's `writePermission` as them again at redemption. The link is spent in that same transaction, so any refusal leaves it unspent. Answers: 201, 404 (unknown secret, or a path naming another target), 410 (used, expired or revoked), 413, 415, 403. The answer is `no-store`, carries no `ETag` or `Location`, and drops the CORS headers an outer layer set. `invocationLog` writes the secret segment of that path as `[redacted]`.

  Only the secret's SHA-256 is stored, in the new kernel-owned `_substrat_upload_links` table, and a module that persists the secret is refused as it is for `ctx.capabilities`. A copy of a scope starts with no links. Three kernel-authored events, `attachment.upload-link-minted`, `attachment.upload-link-redeemed` (written with the `attachment.added` it caused, and naming the attachment) and `attachment.upload-link-revoked`, join the reserved set. `ScopeHost` gains `inspectUploadLink` and `redeemUploadLink`, both optional like `getCapabilityAttachments`. `lint:permissions` renders an _Upload links_ section for a vertical that declares one, and `@substrat-run/contract-tests` adds `uploadLinkContractSuite`, which both adapters run. Existing upload routes and their behaviour are unchanged.

- f855218: A query gateway for the Tier-2 lake (part of #1334). `GET /tenants/:tenantId/lake/events` reads one tenant's events from `kernel.events`, newest first, with filters for scope, event type, entity, actor, operation, version, impersonation and an `occurred_at` window, paged by event id. The tenant is the path segment and nothing else: `lakeEventsInput` has no tenant field and refuses unknown keys, the gateway builds every statement itself with `tenant_id = '<tenant>'` as its first condition and only values from a quote-free alphabet, and an answer holding any row of another tenant is refused whole. It returns the event envelope only: no payload, `subject_id`, authorization chain or impersonation record until erasure reaches the lake. Every read writes a K-24 access row (`lakeEvents`, a new arm of `delegatedReadRecord` whose scope may be null) before anything is returned, and a failed write fails the read. The route is staff only. It answers 501 unless the host passes a `lakeQuery` engine. `createR2SqlEngine` is the R2 SQL engine for that seam, and it has not yet been run against a real lake.
- a8b0842: Add a staff/service API and `substrat connection bind|bindings` for existing Planima and Fortnox connections. Verify the landing permission in the serving scope before binding, reject copy or mismatched-vertical targets, and audit binding changes. Read hosted connector permissions from the serving deployment rather than the control plane's placeholder scope. This door does not grant new authority or change sweep cadence.
- 58f90ca: A scope-store script's entry checks every call with `verifyScopeStoreCall` before it constructs the kind's class, and refuses unless the object's own id is the id of the signed name (#2289). The kind gets the exact body that was verified, its own bindings only (the entry's `SUBSTRAT_STORE*` bindings are stripped from its env, and the upload sets `disallow_importable_env` and `disable_ctx_exports`, so neither an imported `env` nor `ctx.exports` reaches them), one instance per object, and its alarms. `withStoreEntry({ className, script, callerPublicKeys, platformPublicKeys })` puts the entry in front of a kind bundle, and refuses the entry's reserved module, class and binding names, a key listed for both audiences, and a kind flag of `allow_importable_env` or `enable_ctx_exports`.
- 00253e0: A scope-store call carries an Ed25519 signature over the audience, the key id, the store script, the object name, the operation, the body, the issue time and a nonce (#2287). The router signs audience `caller` and the control plane signs audience `platform`, each with its own key. A store script holds only public keys, a list per audience so a key can rotate, and checks every call with `verifyScopeStoreCall`. A public key listed for both audiences, or spelled in non-canonical base64url, is refused (`scopeStorePublicKeysFrom`). `PlatformScopeStoreDispatch.hmacKey` is now `platformKey`, a PKCS8 Ed25519 key. The name-only `signScopeStoreName` / `verifyScopeStoreName` and the `./scope-store-mac` subpath are removed.
- 7f8c6bf: Export, wipe, erasure and the meter reach every scope-store binding any version of the vertical has declared (#2286), so an object under a binding a later version dropped is still reached, whatever moved the scope off the version that declared it. A restore still imports only what the destination's running version declares, and the router still admits only that version's bindings.

  `@substrat-run/kernel` adds `HostAdmin.verticalScopeStores`: every binding any version of a vertical declared, with its kind, read by its keys from a directory record (`VERTICAL_SCOPE_STORES_DDL`), with no per-version work once the vertical is indexed. `publishVersion` keeps that record in the transaction that inserts the version, and refuses (`conflict`, 409 at the push) a version that declares an existing binding as another kind, judged against every older version, or one binding twice: a binding keeps its kind for the life of its vertical. A vertical whose versions were stored before the record is indexed by its first read or publish. `@substrat-run/adapter-sqlite` and `@substrat-run/adapter-cloudflare` keep the record, and `@substrat-run/contract-tests` holds both to it.

  `@substrat-run/control-plane-api` adds `runningVersionStoresOf`, the running version's stores alone; `scopeStoresOf` is now the union. A backup, a full pull or a fork's export leaves out a binding only an earlier version declared when its export is empty, and refuses (409) one that still holds data, naming the binding: declare it again in a version the scope runs, or reap the scope without a backup.

- d175d87: A scope is taken out of routing before its stores are wiped (#2285). The snapshot delete, the preview reap and the sweeper's snapshot reap first decide every refusal they can (the reap claim, a copy the platform cannot reach, stores that cannot be named), then unbind every hostname of the scope, then wipe its stores, then delete it. `HostAdmin.unbindHostname` takes an optional owner, and the unroute passes it: a hostname is removed only while its row still names that tenant and scope, decided by the delete itself, so a name rebound to another scope meanwhile stays bound there. A refused reap leaves the scope routed and untouched.

  Subject erasure is fenced against a bind, a promote, a rollback or a serving re-upload that lands while the stores are erased. `@substrat-run/kernel` adds `SubjectErasureFence` and one shared claim (`SUBJECT_ERASURE_CLAIM_SQL`): it requires the scope's bound version, serving pin, erasure epoch, copy inventory and the serving pointer's exact (ref, version) pair to still be what the erasure read. `finalizeSubjectShred` takes it as `expected`, and `shredSubject` takes it as an optional `fence`, so the direct arm claims the same way, and a moved scope answers 412 with the key kept. `@substrat-run/adapter-sqlite` and `@substrat-run/adapter-cloudflare` take that claim, and `@substrat-run/contract-tests` holds both to it. `@substrat-run/control-plane-api` adds `unrouteScope`, `claimScopeScriptReap` and `drainScopeScriptCopies`.

### Patch Changes

- 226f45a: Every refusal the control-plane API answers is now an RFC 9457 problem document served as `application/problem+json`, including the ones a route decides itself (an unknown scope, a forbidden credential, a capability this plane is not configured with), not only the ones raised by a throw. Statuses and the `error` sentence are unchanged, and so is every other member a refusal carried, so existing clients read the same answer; they also get `type`, `title`, `status`, `detail` and, where the failure has one, a `code`. Where the API runs as the top-level app (a node server or self-host), a request no route matches answers a `not_found` problem instead of a plain-text 404; mounted under another app, that app's own fallback still answers. The API logs `control-plane.non-problem-refusal` (method, route pattern, status) if anything still answers a failure in another shape.
- a9cbb6d: A scope-store kind's release is stored, canaried and rolled out by a person (#2300). `substrat store-kind upload` stores a kind's package under its sha256, before or after its pin lands; `rollout` canaries a pinned release on the platform's own object through every reserved operation, then moves every vertical that declared the kind, holding the kind against pushes while it does; `rollback` returns to the immediately previous good release. A failure returns the verticals already moved. Each pin now names the `schema` its release migrates to, and no move lowers it.
- 03cd8e7: A Python store kind gets a Python twin of the platform's store entry, and it checks every call with the same verifier as the JavaScript entry. The upload ships that verifier beside the Python entry as an ES module. The entry's module names, the Python entry and the verifier included, are reserved, so a kind release may not ship a module under any of them (#2290).
- 1bf5425: When a vertical declares a scope store, its store script is put in place before the vertical itself is uploaded, on a push and on a serve (#2210). The script is a Python worker. Its entry checks the envelope with the same verifier the JavaScript entry uses.

  A store kind's registration now pins its releases as D-63 requires: each release is pinned by the sha256 of its bundle (`storeKindReleaseDigest`, which also covers the module the entry imports) and by the source commit it was built from. Module names in a release are printable ASCII. Every upload re-hashes the bytes it is about to send and refuses bytes that are not pinned. A push or a serve never moves a store script to another release. If the platform's entry or a key list changed, a push or serve rebuilds the script at the release it already runs. A kind with no release to run is refused.

  A release's modules must sit in one `kind_<name>/` package. A store upload failure is recorded as an ops failure and stops the vertical's upload.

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
  - @substrat-run/control-plane-client@0.2.0

## 0.147.0

### Minor Changes

- 7a1ab65: An app that keeps no owner of record (no `resolveOwner` hook) now receives what each new version declares on its existing installs. Until now its reconcile answered 501, so an install provisioned before a version that adds a peer, a schedule or a connection grant never received it, and a peer's calls stayed refused.

  The platform's reconcile and `substrat scope provision` now ask for the ownerless reconcile (`ownerless: 'seat'`). The vertical seats only the tuples its running version declares: schedule grants, peer permissions, and the connection grants the platform delivers. It also re-applies the switches the platform recorded off. It changes nothing else. It writes no owner, leaves roles, entitlements, identity links and sealing keys as they are, and reconciles no entity-grant shapes. It answers `owner: null`. `substrat scope provision` then says the owner was not re-sourced, and that a locked-out owner is not repaired by it. An app that keeps an owner of record but has none for the install still answers 409, and is retried until the record exists. An entitlements delivery does not ask for the ownerless reconcile and is refused as before. `adapter-cloudflare` adds `seatScopeLocal`, which only seats a scope already provisioned for that tenant.

  The console's "Re-run provisioning" says the same when no owner was re-sourced. The "What this app calls" panel now names the second reason a target can grant an app nothing: its install predates the version that declares the app as a peer.

- cb957bc: A vertical can declare `scopeStores`: one platform-run object per scope, a binding plus a kind. The only kind is `graph`, and it has no default. A hosted upload carries no store binding: the vertical's calls go through the platform. A binding already used by another store is refused, and so is `ATTACHMENTS`. A kind with no registration is refused by the push and again by the control plane. No kind is registered yet, so declaring a scope store does not deploy one.
- cb957bc: `getScopeStore` is a door of its own. It checks the tenant and the scope, builds the object name itself, and returns a stub whose `invoke` takes an operation and an input. A `substrat.*` operation is refused before the store is called. A store that answers `{ error }` becomes a `StoreError`, whose taxonomy code comes from the status and whose own code and body ride along. The Cloudflare host reads `SUBSTRAT_STORE_<BINDING>` from the worker env, a direct binding for local development and tests; a hosted upload carries no store binding. The pure adapter checks the directory and then calls the `ScopeStoreRunner` configured for that binding; with no runner configured it refuses.
- 4d14a81: Subject erasure reaches scope stores. `shredSubject` calls `substrat.erase` after the scope-side redaction and before the subject key is destroyed, so a store that errors leaves the key and a retry converges. The receipt gains `storeErasures`. An orchestrated erasure calls the stores once, through the platform's own path to the store script, and passes that result into `finalizeSubjectShred`.

  Erasure fails closed (#2242). A scope that may hold a store has its stores erased, and one whose stores cannot be named or reached refuses the erasure (503) with the key kept. A Cloudflare host with no control plane, a store binding and no `scopeStores.vertical` refuses `unavailable` instead of answering an empty list. The control plane's rule is gated on the store-kind registry, so while no kind is registered erasure proceeds as before. `ControlPlaneApiOptions.storeKinds` names the registry a control plane judges against (`STORE_KINDS` by default).

- 5b1c20f: Scope-store script names. `scopeStoreScriptName(vertical, kind)` gives each (kind, vertical) pair its own script name, and two different pairs never share one. The name carries no release and no version, so a new release of a kind is planned into the same script. The `substrat-store` script names are reserved: a vertical slug that would deploy under one is refused at registration and at push, and a tenant slug inside that name space is refused when the tenant is created. A store kind id is `[a-z0-9]+` (`storeKindId`), and a kind registration no longer names its own script.

  The control plane gains `scopeStoreUploadPlan`, which lists the store scripts a vertical's stores need, and `verticalUploadBindings`, which both of a vertical's uploads now use. A declared scope store adds no binding to a vertical's upload, and `scopeStoreScriptBindings` is removed. Nothing uploads a store script or signs a store call yet, and the plan carries no Durable Object migration. Objects stay put across a kind's releases only because the script name and the object name are both stable.

  The name MAC helpers in contracts are internal and not a supported API.

- 1ce756e: An invocation line names the scope-store calls a request made: the binding, the operation, whether it succeeded, and how long it took. The vertical passes nothing. The platform runs each request in an `AsyncLocalStorage`, and a store stub reads the request's record from there. An observer passed to `getScopeStore` still wins, and a call made outside a request is neither logged nor refused. The input is not on the line, and neither is the store's error body. A request that made none keeps the line it had. A request that made more than 16 has its first 16 named and the rest counted in `storeCallsDropped`.

  A store operation name is now a fixed label: no `@`, no whitespace, no `:`, at most 64 characters (`storeOperationName`). The door refuses any other name before the call, so it never reaches a line. A kind's catalog is held to the same rule.

  The platform entry imports `node:async_hooks`. A wrapped script that has neither `nodejs_als` nor `nodejs_compat` is uploaded with `nodejs_als` appended to its flags. A script that opts out with `no_nodejs_als` keeps its flags; with no `nodejs_compat` either, its line names no store calls.

- b854efd: A scope dump carries its scope stores. `stores` lists each binding with its kind and opaque tables, and defaults to an empty list, so a dump from before stores still loads. On a host that runs its stores itself (the pure adapter, in dev and in tests), export, import, restore and snapshot carry them, and reap and fork delete wipe them before the scope's own storage goes. A restore refuses, before anything is written, a binding that is not bound, a store of another kind, and stores for a scope with no vertical. The scope's tables load before its stores. A backup copies the stores unsealed, and a masked export omits them.

  Hosted, the control plane reaches the stores through its own path to the store script (#2254), never through the vertical. With no store kind registered it reaches none, and every copy runs as before.

- 1ad1426: The platform can call a scope store's reserved operations. `substrat.size` answers `{ bytes }`, `substrat.erase` takes `{ subjectId }` and answers `{ erased }`, `substrat.export` answers `{ tables }`, `substrat.import` takes `{ tables }`, replaces the object and answers how many tables it wrote, and `substrat.wipe` answers `{}`. `callReservedStoreOperation` is the only caller, and it refuses any other name. `HostAdmin.scopeStoreSizes` reads each declared binding and writes the access log.
- b4bb938: A restore re-erases tombstoned subjects from scope stores without ever refusing the restore. The replay reads the target scope's erasure marks and, when the source is a scope of the same tenant on this host, the source's too. When the source is unknown (another host's backup, an upload, a deleted snapshot), the restore still lands and returns `storeErasureIncomplete: true` with `storeErasureSourceUnknown: true`; the restore route answers `incomplete` and `sourceUnknown`. The result is present only when `storeErasuresReplayed > 0` or `storeErasureIncomplete`; absent means no erasure had to be replayed and none is missing, which is also what `restoreScope` returned before. The kernel exports `replayStoreErasures`, which both adapters and the control plane use. A hosted snapshot reports its fork's replay on its answer the same way. The restore route refuses, before any write, a dump store whose binding the destination's version does not declare or whose kind differs. The control plane now names a scope's stores from the version its script runs, through one resolver, `scopeStoresOf`, used for backup, full pull, the full tenant export, snapshot, reap, restore, erasure and the sweep. Before, an install on the serving pin was backed up, reaped, restored and erased without its store. The router's route read applies the same rule, and gives a scope pinned to a script other than the current serving one no store. A store list that cannot be resolved refuses with 503 once a store kind is registered (`mayHoldScopeStores` in contracts), and a hosted control plane with no route to the store scripts refuses rather than skips (`unreachablePlatformScopeStores`). A store-call validator is no longer duplicated: the store-call request uses contracts' `storeOperationName`, which also refuses whitespace other than a space. An orchestrated shred with no platform path to the stores no longer hands the host an empty erasure list, so a host with co-located stores erases them in the finalize, as its direct shred does. A vertical no longer serves `/internal/scope-store-sizes`, `/internal/scope-store-erase`, `/internal/scope-store-export` or `/internal/scope-store-import`, and `VerticalClient` loses `scopeStoreSizes`, `scopeStoreErase`, `scopeStoreExport` and `scopeStoreImport`: the control plane signs the object name and calls the store script itself, for size, erase, export, import and wipe, so the vertical holds neither the store namespace nor the key.

### Patch Changes

- 8ff761c: The control plane now refuses a vertical's own durable-object binding that takes a per-tenant or scope store's name, as the push already did. Both use `storeNamesOfBindings`. A scope store's error envelope is read only with a status from 400 to 599, and a `StoreError` carries the store's body to a client only for a 4xx whose JSON is at most 1 KiB (`STORE_BODY_MAX_BYTES`). Both adapters start and stop scope-store runners through `scopeStoreLifecycleOf`. A retried start no longer starts a runner twice. `close` waits for a start in flight, so no runner starts after it, and then calls `stop` on every runner even when one throws, reporting several failures as an `AggregateError`. An own durable-object binding is also compared with the injected per-tenant and scope runtime names, as every static binding is.
- Updated dependencies [9926c53]
- Updated dependencies [7a1ab65]
- Updated dependencies [8ff761c]
- Updated dependencies [cb957bc]
- Updated dependencies [cb957bc]
- Updated dependencies [4d14a81]
- Updated dependencies [5b1c20f]
- Updated dependencies [1ce756e]
- Updated dependencies [b854efd]
- Updated dependencies [23840a7]
- Updated dependencies [b854efd]
- Updated dependencies [1ad1426]
- Updated dependencies [b4bb938]
- Updated dependencies [cb957bc]
  - @substrat-run/contracts@0.147.0
  - @substrat-run/kernel@0.147.0
  - @substrat-run/control-plane-client@0.1.12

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
  - @substrat-run/control-plane-client@0.1.11

## 0.145.0

### Minor Changes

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

- 55d60cf: A vertical's internal `POST /internal/restore` and `POST /internal/snapshot` routes now require `tenantId` (#2035). This changes the behaviour of an internal route and **breaks any caller that sends no tenant**. The repo has no such caller: the control plane's `VerticalClient` sends the tenant on both.

  A body without one is refused before any scope store is touched, so the refusal writes nothing. The answer is `400`, `application/problem+json`:

  ```json
  {
    "code": "validation_failed",
    "error": "the input did not parse",
    "errors": [
      {
        "path": "tenantId",
        "message": "Invalid input: expected string, received undefined"
      }
    ]
  }
  ```

  To fix it, send the tenant the scope belongs to. The restore records it as the scope's tenant in the load's own transaction, then re-projects the vertical's roles for it. That repair now always runs. The snapshot records it on the copy and refuses a source that belongs to another tenant.

  Why: a load that named no tenant could land a scope holding neither a tenant record nor role rows. A dump from a world that keeps its roles outside the scope is one example. A control-plane-less host's doors have nothing to check the (tenant, scope) pair against in such a scope, which is the compatibility state #2035 is meant to end.

  `VerticalClient.snapshotScope` now types `tenantId` as required.

  Deploy order: the control plane must be running a release that carries #2033 (control-plane-api 0.137.0 or later) before a vertical re-pushed on this vertical-host is snapshotted. An older control plane sends no tenant on a snapshot, and the snapshot is refused with the `400` above.

- 48e9503: A binding-shape drop now waits for the retirement to have finished in every install, not only for each install to have reconciled the retiring version (#2185).

  A reconcile that gave a retirement up (`retirementsLeftOpen`) used to write its receipt all the same, and its answer about retirements never reached the control plane, so the install read as done and the retirement was never run again. The reconcile now reports how many retirements it left open, and the directory records, beside the receipt, the version whose retirements finished in that scope. The gate judges an install whose retirements did not finish as still holding the keys its version retires, and the sweep counts it behind, so the next pass runs the retirement again.

  - contracts: `retiredKeysOf(shape)`, the keys a retirement takes back, reused by the kernel's reconcile and the gate. `Scope.retirementsFinishedVersionId`.
  - kernel: `HostAdmin.markScopeProvisioned` takes an optional `ReconcileOutcome` (`{ retirementsFinished }`) and writes both columns in one write. `PROVISIONED_VERSIONS_SQL` groups by (version, finished); `installReconciled` makes one install's group. An install whose retirements did not finish is behind. The sweep's window is shared between installs whose receipt is behind, which take most of it, and installs behind on their retirements alone, which are owed a quarter (at least one slot); a slot one class does not need goes to the other, so neither class starves the other. **A `reconcileScopeFn` that resolves `void` now means "not finished, ask again"**: it writes the receipt with no finished version, so every install it reconciles stays behind and is reconciled on every pass. A host running its own sweep should resolve `{ retirementsFinished }`.
  - adapters: a directory migration adds `scopes.retirements_finished_version_id` (nullable, no backfill: every existing install reconciles once more). The hosted `provisionScopeLocal` (adapter-cloudflare) counts `retirementsLeftOpen` whenever it reconciled shapes; a kill switch clears both columns.
  - vertical-host: `/internal/reconcile` answers the count adapter-cloudflare's host returns. A vertical needs **both** packages at this release to report it: an older `@substrat-run/adapter-cloudflare` counts nothing and an older `@substrat-run/vertical-host` answers nothing, and either way the platform counts the retirements of a version that retires a key as not finished. Push a version built on current releases of both before dropping a shape you retired.
  - control-plane-api: `reconcileOutcomeOf`, and the reconcile and provision routes record the outcome. A governed restore, and a kept copy restored forward, now clear the receipt (and the finished version with it), as a rewind already did: the data loaded may predate a reconcile, a finished retirement included, so the sweep reconciles the install again.

### Patch Changes

- e786ff0: A version can no longer strand people a link bound (#2178).

  People a binding invite bound to their record keep the shape until they are released, and every way of releasing them needs the shape: an unbind needs it to bind, a retirement needs it to be a bootstrap shape, an erasure finds them through the holder the scope recorded. A version that removes a binding shape, moves its holder to another table or column, turns it into a sharing shape, or drops a key from it without retiring that key is now refused wherever it would come to run where the shape binds: a promote (judged against the channel's version and against each owned scope a private promote re-points), a bind, and a route onto a serving script. A rollback to a version from before the shape is refused the same way. No acknowledgement passes it. Retiring is the way through: keep the shape with every key in `retired` and none in `permissions`, then drop or move it in a later version. A retirement reaches an install only when that install reconciles the retiring version, so each primary install a move reaches is also judged from the version it last reconciled, and the drop stays refused until every one has. An install with no receipt (a kill switch, a rewind or a restore cleared it, or it is new) counts as not reconciled until the sweep's next pass, and the refusal names the installs it waits for. Dropping only `bind` is still allowed. The promote, the serve and the bind also judge from the version served in place and from what each install runs.

  - contracts: `bindingShapeBreaks`, `bindingShapeRefusal` and `BINDING_SHAPE_REFUSAL`; `assertNoBindingShapeBreak` judges two stored manifests and fails closed on grant shapes it cannot read. The registry diff reports a holder change (`grantChanges[].holder`, read by `holderLabel`), and `grantShapeHolderNotes` says it, so every review of a promote shows it.
  - kernel: `scopeMoveOf`, the before/after running versions of a bind or a route change, shared with the export-break gate; `PROVISIONED_VERSIONS_SQL`, the distinct versions the installs a promote or a serve moves last reconciled.
  - adapters: `promoteVersion`, `setVerticalServing`, `bindScopeVersion` and `setScopeServingRef` refuse such a move `precondition_failed`, ahead of the acknowledgements. `bindingImpact` refuses it too, so a caller that asks before moving data stops first.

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
  - @substrat-run/control-plane-client@0.1.10

## 0.144.0

### Minor Changes

- 134e6c2: **Breaking:** the kernel no longer exports the signed connect state (part of #1978).

  - `signConnectState`, `verifyConnectState`, `ConnectStateError` and the `ConnectStateClaim` type now live in `@substrat-run/control-plane-api`, beside the connect-URL and connect-link relays that mint it. The dashboard, which verifies it, already depends on that package. Import them from `@substrat-run/control-plane-api` instead.
  - `CONNECT_STATE_PURPOSE` is no longer exported. The purpose label and the token format are unchanged, so a state minted before the release still verifies after it.

### Patch Changes

- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
- Updated dependencies [134e6c2]
- Updated dependencies [6dc8097]
  - @substrat-run/contracts@0.144.0
  - @substrat-run/kernel@0.144.0
  - @substrat-run/control-plane-client@0.1.9

## 0.143.0

### Minor Changes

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

### Patch Changes

- bc2d0e1: Every 5xx the control-plane API answers now lands an ops-failure row, including the ones a route answers itself instead of throwing. A failed preview re-push used to answer 502 with a Cloudflare `reference = <id>` and leave no record, so the reference the CLI printed found nothing in the console. The row names the vertical by its full slug and the tenant that owns it, so it also shows in that tenant's dashboard, and its write is handed to `waitUntil` so it is not cut off once the response is sent.
- Updated dependencies [e55e06c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [e55e06c]
- Updated dependencies [dfb653b]
- Updated dependencies [88a4380]
- Updated dependencies [f1c6c9a]
- Updated dependencies [6c44d57]
- Updated dependencies [9454e61]
  - @substrat-run/contracts@0.143.0
  - @substrat-run/kernel@0.143.0
  - @substrat-run/control-plane-client@0.1.8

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

### Patch Changes

- 6a81de3: Backfill the copy ledger with the per-script scope copies made before it existed. A staff route (`POST /scope-copies/backfill`) walks the admin log page by page, a dry run unless told otherwise. It derives where each scope's data lived from that scope's own rows: the serving scripts it was pinned to, the versions it was bound to while unpinned, the `prod` version its slug was born into, and, for a fork, its source's route at that moment. Each such script the ledger does not yet name is recorded as `retained` and audited as `backfillScopeCopy`, so reap and erasure reach it. A dry run reads no store; a real run reads only a derived home's metadata, and nothing wipes or deletes. What cannot be derived (including a birth whose slug changed in the 15 minutes before its directory row was written), or a script no deployment answers for, is reported as a failure and recorded in the ops log, and is never marked clean. Subjects erased in a scope before its copies were recorded are reported on every run. Once a move's own ledger entry for the same script settles, the backfilled entry settles with it.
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

- Updated dependencies [6a81de3]
- Updated dependencies [6a00cfc]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0
  - @substrat-run/kernel@0.142.0
  - @substrat-run/control-plane-client@0.1.7

## 0.141.0

### Minor Changes

- ae43f7a: Read sampled, tenant-scoped field coverage from Workers Logs, joined to router-owned dispatches and grouped by the effective sampling rate. The dashboard shows vertical-asserted per-field counts and the not-observed tail.

### Patch Changes

- 6a05977: Track per-script scope copies in a directory ledger before any are written, through confirmed carries, adopts and rebinds; retry fenced cleanup, and drain recorded copies during reap. Coordinate subject redaction across recorded copies before destroying its key. A copy move whose request died is settled by the scheduled sweep once its lease runs out, so it no longer blocks erasure or reap. A destination restore carries the move's lease and refuses itself once it has run out. After a confirmed adopt-serving or cross-lineage rebind, the copy left in the old script is deleted by the sweep, under the same fence as a carry's source; take a snapshot first to keep a way back.
- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
- Updated dependencies [6a05977]
  - @substrat-run/contracts@0.141.0
  - @substrat-run/kernel@0.141.0
  - @substrat-run/control-plane-client@0.1.6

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

- 100b47c: A vertical can declare where its scope lifecycle is held: `"lifecycle": "router"` in package.json's `substrat` block. A vertical built on `@substrat-run/vertical-host` leaves it out and keeps receiving each scope's lifecycle at `/internal/lifecycle`. A deployment that serves its own `/internal/*` surface and does no work a request did not start declares `router`: the router's refusal of a held scope's requests is then the whole hold, and the platform delivers that vertical's scopes no lifecycle and does not ask them for a tenant record.

  `substrat push` carries the field in the deploy manifest (`lifecycleHold` in contracts), the control plane stores it on the vertical's registry row beside `sendsEmail` and refreshes it on every push, and the lifecycle delivery's targets leave those scopes out. The auth-server declares it. Before this, every lifecycle delivery to it answered 501, and since the heal began asking every served scope for its tenant record, each pass wrote an ops failure for each of its scopes.

- e5bd928: Connectors can now finish their own credential on the platform side, and serve a public certificate (#2100).

  `@substrat-run/control-plane-api`: a `ConnectionInspector` may declare `prepareCandidate(candidate, previous)`. The connection upsert runs it before the connect-time probe, so the probe checks exactly what gets stored, and on a rotation it receives the live connection's secret. A provider can therefore generate part of a credential where it is sealed (the Microsoft 365 connector generates a per-connection keypair there) and keep it when someone edits the other fields. An expiry it returns lands on the connection unless the caller named one, and `null` clears the one the connection held (the Microsoft 365 connector returns it when a certificate is replaced by a client secret). The relay looks the preparation up per provider before it opens the live credential, so a provider without one rotates even when the old secret no longer opens. The upsert now looks up the live connection before probing rather than after, with no change in behaviour for providers that declare no preparation. A new `GET /tenants/:t/connections/:id/certificate` route serves the public certificate a connection signs in with, through the inspector's new `certificate`, and answers 404 when the connection has none.

  `@substrat-run/contracts`: `connectionCertificate` gives that route's shape: `pem`, the `thumbprint` as the provider's own console shows it, and `notAfter`.

  `@substrat-run/kernel`: `HostAdmin.updateConnectionSecret` takes `null` for `expiresAt`, which clears the connection's expiry. Omitting it still keeps the current one. Both adapters implement it, and the contract suite holds them to it.

- a1f40e5: Tenant admins can choose the target scope for a calling app's peer calls when their tenant runs multiple instances of one vertical. The directory keeps the choice per caller scope and target vertical; both synchronous and queued calls resolve through it at execution. A suspended target resumes when restored; an archived or deleted target requires a new choice. A foreign scope cannot become a target. The dashboard offers the picker and the console shows existing choices.
- 655141a: The schedule and peer kill switches (`revokeFromSystem`, `restoreToSystem`, `revokeFromPeer`, `restoreToPeer`) no longer drop a refused or failed outcome row without a trace (#2089). Both adapters used to write that row best-effort and discard the error. The audit now works the way #2064 made the owner hand-over and member changes work:

  - **A refused or failed switch whose outcome row cannot be written** still answers with its own error (`not_found`, `conflict` and so on). The missing row is logged as `audit-outcome-unrecorded`, with the flow (`system-switch` or `peer-switch`) and the operation id.
  - **A switch that moved but whose `applied` row cannot be written** answers success with `auditWarning`, beside the position it moved to. Before, it threw the log's error even though the switch had moved. `systemSwitchResult` and `peerSwitchResult` carry the optional `auditWarning`.
  - **The scheduled settle closes these intents too.** The four switch actions are in `AUDITED_CHANGE_ACTIONS`, so `settleUnrecordedOutcomes` writes an `unknown` row (the intent's own fields, plus why) and an ops-failure row for each one left without an outcome. `GET /admin-log` gives their rows the `audited` field. The switch history counts only `applied` rows, so an `unknown` row moves no recorded position.
  - **A delegated switch call is bounded.** `VerticalClient.systemSwitch`, `peerSwitch` and `switchFence` run under `AUDITED_CALL_DEADLINE_MS` (60 s), the deadline the settle's one-hour grace is built to outlast. Past it the call is aborted and answered `504`, and the switch is audited `failed`. A `504` does not prove the switch stayed still, so its position should be read before retrying.
  - **The console's Schedules card and the dashboard's Peers panel show the warning.** A switch that moved but went unrecorded shows that it was made, that it could not be recorded, and that there is nothing to redo.

  The outcome write is one kernel helper, `recordAuditOutcome`, used by the control plane's `auditedChange` and by both adapters' switch paths. The kernel also exports `UNRECORDED_OUTCOME_LOG`, `auditWarningOf` and `SWITCH_ACTIONS`. `auditOperationId` and `isWellFormedText` moved to the contracts' id module and are still exported from the package root. The `operationId` of `systemSwitchResult`, `peerSwitchResult` and `systemSwitchRecord` is now an `auditOperationId`: a well-formed string. `peerContractSuite` and `systemSwitchContractSuite` take a fixture with `refuseAdminRows`, built from the exported `adminRowFaultSql`.

- ced5130: A vertical can mint a shareable provider connect link (connections.md §3.5.4). `requestConnectUrl` serves the person in front of the vertical, who clicks within fifteen minutes. A bookkeeping bureau also has to get each client company's own Fortnox administrator to approve, and that person opens a mailed link days later with no account anywhere.

  - `mintConnectLink`, `listConnectLinks` and `revokeConnectLink` (vertical-host) call the new `/internal/connections/connect-links`, `…/list` and `…/revoke` relays, behind the vertical's own `ctx.check` as for `requestConnectUrl`. A link lives 7 days by default and 30 at most. The 15-minute limit on `requestConnectUrl` is unchanged.
  - The link is a row the platform holds in the directory, `_substrat_connect_links`, beside the connections. The consent callback spends it before storing the credential, so it connects once. Revoking it stops the URL working. If the store fails, the link is put back so it can be opened again. List and revoke name links by id: `listConnectLinks` takes the `linkIds` your mints returned (1 to 100) and answers only those that belong to the calling scope, so keep each link's id on your own row.
  - `HostAdmin` gains `mintConnectLink`, `getConnectLink`, `listConnectLinks`, `revokeConnectLink`, `consumeConnectLink` and `restoreConnectLink`. Both adapters run the kernel's shared statements over the kernel's `CONNECT_LINKS_DDL`, and `connectLinkContractSuite` (contract-tests) holds each adapter to them. Every change to a link is written to the admin log, in the same transaction as the change. `listConnectLinks` accepts an `ids` filter.
  - `ConnectStateClaim` (kernel) has an optional `linkId`. A claim with a malformed one fails verification.
  - The control-plane API adds tenant routes under `/tenants/:t/connect-links` (list, read, consume, restore, revoke). A tenant credential can reach them.

### Patch Changes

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
  - @substrat-run/control-plane-client@0.1.5

## 0.139.0

### Minor Changes

- ec25a00: Findings with a lifecycle (#1748): a tenant-scoped inbox of anomalies, triaged like email.

  - A finding is one per (tenant, kind, subject), in a new directory table `_substrat_findings` (`FINDINGS_DDL`, kernel-owned, so both adapters run the same statements). Kinds: `recurring` (a tenant's own ops failures on one `_substrat_issues` fingerprint), `invariant` (a failed scheduled run) and `drift` (a freshness expectation judged stale). Each is opened on write by `recordOpsFailure` / `recordSweepRun` themselves: no cron, no scan, one indexed rule lookup and one upsert per occurrence. A replayed drain the sweep record ignores is not counted again.
  - Statuses `open`, `acked`, `resolved`, `suppressed`, with a `regressed` flag; the issue statuses map 1:1 (new → open, regressed → open + regressed, resolved → resolved, ignored → suppressed). A resolved finding seen again reopens `regressed`, and when it came back under a version other than the one it was resolved under, that version is its `likelyCause`.
  - A finding carries the tenant's own count, versions and scope, an `evidence` reference to where its rows are read, and the codes seen — never the evidence's free text, and never the fleet count of a fingerprint it shares with other tenants.
  - `HostAdmin.listFindings`, `setFindingStatus` (acknowledge / resolve / reopen, keyed on the tenant), `createFindingRule` / `revokeFindingRule` / `listFindingRules`. A suppress rule names at least one of kind, operation, code or subject and expires within `FINDING_RULE_MAX_DAYS` (90); covered occurrences are still counted. Every mutation is audited (`setFindingStatus`, `createFindingRule`, `revokeFindingRule`).
  - `HostAdmin.pruneFindings(actor, limit)`, run by the platform sweep as its own `findings` phase: an open or acked finding quiet for `FINDING_RETENTION_DAYS` is resolved as `stale`, with a `resolveStaleFinding` audit row written in the same unit, rather than deleted; resolved and suppressed findings are deleted once both their last occurrence and their last resolve are past the horizon, and expired rules once their expiry is. `PlatformSweepReport.findings` carries what it did. A tenant reap clears a tenant's findings and rules.
  - Control plane: `GET /findings` (staff read the fleet; a tenant credential its own tenant), `PUT /tenants/:t/findings/:id/status`, and `GET`/`POST /tenants/:t/finding-rules`, `DELETE /tenants/:t/finding-rules/:id`, path-pinned for the tenant credential and absent for builders.
  - Dashboard: `GET /api/findings`, `PUT /api/findings/:id/status`, and `GET`/`POST /api/findings/rules`, `DELETE /api/findings/rules/:id`, each asking the person first. Two new permission keys: `dashboard:read-findings` (owner, admin, member, viewer) and `dashboard:manage-findings` (owner, admin, member). Existing teams receive them through the role reconcile.
  - `findingsContractSuite` holds both adapters to it.

- 48bf765: An installed vertical's members can be managed from the dashboard (#1150): listed, invited, moved between roles and removed. Every change is bounded by what the signed-in person holds in the vertical's own scope (§5.1, K-21), asked in the scope task that writes it.

  - Three scope-host verbs on both adapters, held by the permission contract suite: `listScopeRoleHolders(tenant, scope)` returns the live scope-level role assignments. `changeScopeRoleBounded(tenant, scope, caller, principal, from, to)` checks the caller's bound over both roles, then tombstones `from` and grants `to` in one transaction, or writes nothing. `revokeScopeRolesBounded(tenant, scope, caller, principal)` takes every scope role the principal holds, bounded over each, in one transaction. A role the tenant no longer defines confers nothing and is taken without a bound.
  - vertical-host's `mountPlatformSurface` takes an optional `members` hook and serves `GET /internal/members`, `POST /internal/members/invite`, `…/role` and `…/remove`. Without the hook all four answer `501`. The owner of record answers `409` (move it with the owner hand-over), and so does a principal holding a role outside the hook's `roles`, and a role move for someone whose invite is still open (withdraw it and invite again at the new role). A removal takes every scope role first, bounded by what the principal holds, then withdraws the open invite, then unbinds every login, so an accept of the old link afterwards finds nothing. The roster's open invites carry the roles their principal holds now beside the role they were minted at.
  - vertical-auth's `mountInviteRoutes` takes `revokeScopeRolesBounded` in place of `canAssign`: withdrawing an invite is bounded by the roles its principal holds now, asked in the scope task that takes them back, never by the role the invite row recorded at minting, and the grant goes with the row. A vertical passing `canAssign` passes `revokeScopeRolesBounded: (env, node, caller, principal) => host.revokeScopeRolesBounded(node.tenantId, node.scopeId, caller, principal)` instead.
  - vertical-auth's `membersHook({ roles, directory })` builds that hook. `mintMemberInvite` is now the one copy of what an invite is, run by both `mountInviteRoutes` and the platform route. The invite table's rows are plain functions in `@substrat-run/vertical-auth/member-directory`, which the IdentityDO delegates to, and `IdentityDO.listMemberBindings(scope)` gives the identity half of the roster.
  - control-plane-api serves `/tenants/:t/scopes/:s/members` (`GET` and `POST`), `…/members/:principal/role` and `…/members/:principal/remove`, pinned to the tenant. A change is made as the person the tenant credential was minted for (`onBehalfOf`). A credential naming nobody is refused `403`. Each change leaves `manageScopeMember` admin rows, the intent and then the outcome (`HostAdmin.recordMemberChange`).

### Patch Changes

- Updated dependencies [d62f6fb]
- Updated dependencies [98492af]
- Updated dependencies [2a505df]
- Updated dependencies [ec25a00]
- Updated dependencies [4a14c92]
- Updated dependencies [d55b4cd]
- Updated dependencies [48bf765]
  - @substrat-run/kernel@0.139.0
  - @substrat-run/contracts@0.139.0
  - @substrat-run/control-plane-client@0.1.4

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

- 921dfa3: Every `HostAdmin` refusal now carries its error code from the place it is thrown (#113), and the control plane no longer guesses a code from the message. The last fourteen message patterns in `control-plane-api`'s `mapError` are gone, so an untyped throw is always the generic 500.

  - Typed on both adapters: unknown tenant (`not_found`), tenant, org and scope slug already taken, an illegal scope transition, provisioning under an unknown or non-active tenant, an identity pool or vertical re-registered differently, a promotion that needs its permission or migration change acknowledged (`conflict`), an unknown table in the introspection read (`not_found`), the SQL console's read-only refusals (`validation_failed`, from the kernel's gate), and the scope-access gate (`conflict` for a tenant or scope that is not active, `not_found` for a scope with no tenant record). The sentences are unchanged.
  - Refusals the control plane used to answer with the generic 500 now answer their own code. These are: `setTenantStatus(…, 'reaped')` (`validation_failed`); reaping a tenant that is not deleting, or a scope that is not archived or still resolves a hostname; a hostname bound elsewhere; linking into an unregistered or foreign pool; a scope that is not migratable; and reading a reaped scope (all `conflict`). Deleting a primary as a snapshot, and enumerating tenants of a tenant-bound pool, are `forbidden`. An unknown hostname, org, identity pool or system-door module is `not_found`.
  - A refusal raised inside a Durable Object reaches the coordinator with its code. `ControlPlaneDO.reply` and the ScopeDO's `introspectTableReply`, `introspectQueryReply` and `applyProjectionReply` answer a failure as data, and the coordinator rethrows it typed. The original methods still throw, for a coordinator from before this change. The scope-gate and transition refusal records now carry a code on every refusal except a failed migration.
  - **Status changes on a vertical's own surface.** The control plane's statuses do not change. A scope-gate refusal (a tenant or scope that is not active, a scope with no tenant record) now carries a `reason` (`SCOPE_GATE_REASONS`: `scope_not_active`, `scope_unrecorded`). The control plane still answers it as itself (`409` / `404`, naming the status, now with that `reason`). A vertical answers it the way the router answers a hostname with no serving scope, whatever a vertical-supplied mapper decides: `404 not_found`, detail `NO_APPLICATION_DETAIL` ("No application is configured for this hostname."). Before, it was the caller's `400`, or whatever the vertical's own `onError` picked. A request that races a suspension can no longer be told apart from one the router refused. A CP-less vertical's delegated table read answers `404` for an unknown table, where it answered `400`, and the control plane relays that `404`. `vertical-host` drops its `applyProjection refused` pattern, now that the refusal arrives typed. `not_found` may now carry a `reason` extension, as `conflict` and `forbidden` already do.

### Patch Changes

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
  - @substrat-run/control-plane-client@0.1.3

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

- 7adf5c7: Owner claim links are `become` capabilities (#1686).

  The claim link the dashboard's Owner seat card hands an installer used to be a token whose hash the identity directory kept in a table of its own. It is now a `become` capability in the scope's own Durable Object: it expires after `OWNER_CLAIM_TTL_MS` (15 minutes), works once (`maxUses: 1`), can be revoked, and its use is recorded on the scope's spine as `capability.exercised`. What a claim link does for the installer is unchanged: the 15-minute first-sign-in window, "a new mint retires the old link", and one refusal for every failure.

  - `mintOwnerClaimLink` takes the identity directory and the scope host, the scope's `{ tenantId, scopeId }`, the origin, and optionally the platform actor that asked: `mintOwnerClaimLink({ directory: identityDo(env, ref), host: hostFor(env) }, ref, input.origin, input.actor)`. It mints the capability, records it in the directory as the current link, and revokes the previous one.
  - `mountOwnerClaim` (new subpath `@substrat-run/vertical-auth/owner-claim-routes`) is the redemption, `POST /api/claim-owner`, so a vertical no longer writes its own. It refuses a signed-out caller before reading anything, checks that the secret is the current link before exchanging it (so a stale or unrelated secret is refused without spending its use), exchanges it, and binds the signed-in subject. `noun` and `onClaimed` cover the parts a vertical owns.
  - `IdentityDO` gains `ownerClaimTarget`, `recordOwnerClaim`, `ownerClaimMatches` and `claimOwnerByCapability`, and loses `mintOwnerClaim`. `claimOwner` stays, redeem-only, for links minted before this release: those still work until they expire, at most 15 minutes after the deploy, and a new mint deletes them. It is removed in the next release.
  - `CloudflareScopeHost.mintCapabilityLocal` and `revokeCapabilityLocal` are the platform's `become` mint and revoke for the deployment that serves a scope. They are host methods, not module verbs: module code mints through `ctx.capabilities`, which mints `act` capabilities only.
  - `plausibleCapabilitySecret` (kernel) is the exchange's own first check on a secret, exported for the redemption route.
  - `/internal/owner-claim` accepts an optional `actor`, which the control plane now sends and the `mintOwnerClaim` hook receives as `input.actor`, so the capability records who asked.

  Re-push a vertical to move its claim links onto capabilities. Until then it keeps minting the old way.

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
  - @substrat-run/control-plane-client@0.1.2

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

- 0c7699d: Add a staff-only, paged and resumable pass that heals every legacy preview still pinned to its vertical's serving script: it carries the data off the serving script into the preview's bound version, binds that version, then clears the pin (#1724).

  A scope reap, a tenant reap and the bulk `adopt-serving` now refuse a body that is not valid JSON (400) or carries a key they do not know, instead of reading it as the defaults and running the act. An empty body is unchanged.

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

- 01bf5d4: A kill switch whose answer was cut short no longer reports "Nothing was switched" (#2010).
  When a deployment that has the switch route moved the switch and then lost part of its
  answer (a truncated body, or one that failed to read), the control plane said the deployment
  predated the route and told the operator to redeploy and retry. Now only a status says a
  deployment predates a route: a 404, or a 501 where that deployment's own fallback answers one.
  A body never does. An HTML page in particular can't count, because an old deployment's app
  page and an error page from something in between look the same. Anything else is a 502 that
  says the position is unknown and to read it before retrying. The same rule covers the
  switch status reads, the preview-client calls to a team auth server, the cross-vertical event
  calls, the plain internal calls, and the carry's fenced wipe.

  The console's Schedules and Peers cards and the dashboard's app-to-app panel no longer show
  such a failure as "Refused". They read the position again, show it, and say the switch was
  not confirmed.

  `@substrat-run/control-plane-client` exports `provesNothingChanged(error)`, the one rule both apps
  use to tell a refusal (4xx, or 501) from a failure whose effect is unknown.

- Updated dependencies [1af2d47]
- Updated dependencies [fb1f624]
- Updated dependencies [4fdad69]
- Updated dependencies [4964eb8]
- Updated dependencies [33b2d44]
- Updated dependencies [4eb961d]
- Updated dependencies [30c2cda]
- Updated dependencies [b9b3b82]
- Updated dependencies [3ed9e9d]
- Updated dependencies [cdf32ab]
- Updated dependencies [7a28aea]
- Updated dependencies [7418e7e]
- Updated dependencies [18069f9]
- Updated dependencies [01bf5d4]
  - @substrat-run/kernel@0.136.0
  - @substrat-run/contracts@0.136.0
  - @substrat-run/control-plane-client@0.1.1

## 0.135.0

### Minor Changes

- 1dca2da: An operator can now read the capabilities a scope has minted. `HostAdmin.listCapabilities` returns the directory `ctx.capabilities.list` reads from inside a module, newest first: for each link share or claim link, what it may do (its entity, keys and operation allowlist, or the principal a claim link yields), who minted and revoked it, when it expires and how often it has been used. Live capabilities are listed unless you ask for `includeRevoked`, and you can narrow to one entity. The read is paged: pass the previous page's `nextCursor` as `cursor`, and `nextCursor` is set only when more records follow, so a scope with hundreds of links can be read to the end. A record never carries a secret or a hash. The control plane serves it at `GET /tenants/:t/scopes/:s/capabilities`, to staff only, and reads a hosted scope's directory through the vertical's own `/internal/capabilities`. `ControlPlaneStaffClient.listCapabilities` calls it, and the console's scope page has a Capabilities card. `capabilityStatus` in contracts names a record's standing (live, used up, expired, revoked).
- 04f105e: The control-plane client is its own Apache-2.0 package, and the CLI talks to the plane through it (part of #971).

  `@substrat-run/control-plane-client` holds the transport (credential selection, the problem-document reader, `ControlPlaneError`) and `ControlPlaneClient`, reaching nothing but `fetch` and `@substrat-run/contracts`. `@substrat-run/control-plane-api` re-exports it from both entries, so every existing import keeps working; the CLI depends on the client rather than on the AGPL server package. The transport gains an optional `headers` option, `ControlPlaneError` carries the raw `body`, `statusText` and response `headers` of a refusal (and the error `fetch` threw as its `cause`), a raw `request()` hands back the `Response`, and `fetch` is resolved at call time; `ControlPlaneBuilderClient` adds typed methods for the routes the CLI calls. Nothing a deployed caller sends or reads changes, and the CLI prints the same requests and the same messages as before.

### Patch Changes

- Updated dependencies [8267b83]
- Updated dependencies [1dca2da]
- Updated dependencies [3328549]
- Updated dependencies [04f105e]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/kernel@0.135.0
  - @substrat-run/contracts@0.135.0
  - @substrat-run/control-plane-client@0.1.0

## 0.134.0

### Minor Changes

- f5689cc: Add `ControlPlaneStaffClient`, the typed client for the control plane's staff surface (tenants, scopes, fleet and log reads, the vertical registry), and a browser-safe `@substrat-run/control-plane-api/browser` entry that exposes it. It shares one transport with `ControlPlaneClient`, so both raise the same `ControlPlaneError` and read a problem document the same way. `ControlPlaneClient` is unchanged: same requests, same headers, same error.

### Patch Changes

- 6f7c650: `mapError`'s `CODE_PATTERNS` table loses three rows — `is owned by`, `is auto-admitted (private self-serve)` and `not admitted` — 19 rows to 16 (#113 phase 5). Both adapters now throw those registry refusals typed as `conflict`, so the code is read from the declaration one branch earlier and the rows had nothing left to match. The response is unchanged — same 409, same detail — and every other row is untouched. An untyped throw of the same sentences now falls through to the generic 500, which is the point, and a new case pins both halves.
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

- 6416ce9: Carry data off a legacy preview's production serving script and clear its serving pin when binding the preview to a version (#1724).
- Updated dependencies [8a32578]
- Updated dependencies [c74c091]
- Updated dependencies [a08c42e]
- Updated dependencies [a128e65]
  - @substrat-run/kernel@0.133.0
  - @substrat-run/contracts@0.133.0

## 0.132.1

### Patch Changes

- a2f02b1: Record each newly applied scope migration's duration and number of SQLite data rows changed. Both adapters preserve null metrics for migrations that ran before recording began, and the control plane carries the new values to the dashboard's schema history.
- 4581381: Add a tenant-pinned connector calls series with absolute time windows for dashboard Pulse. The existing fleet-wide staff series remains available.
- Updated dependencies [a2f02b1]
  - @substrat-run/kernel@0.132.1
  - @substrat-run/contracts@0.132.1

## 0.132.0

### Minor Changes

- 56952c5: Pass the tenant ID through the control plane's delete-scope request to `onDeleteScope`, so a vertical can remove a deleted scope from a tenant-specific registry. The vertical route still accepts older requests without a tenant ID; hooks receive `undefined` for those requests. `VerticalClient.deleteScope` callers now provide both IDs.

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

### Patch Changes

- Updated dependencies [012b2c8]
- Updated dependencies [56091f8]
- Updated dependencies [e5c21fc]
  - @substrat-run/contracts@0.131.0
  - @substrat-run/kernel@0.131.0

## 0.130.1

### Patch Changes

- a10ef67: A preview create no longer wipes another create for the same tag that is still forking (#1920). A second create that finds the tag's preview still `provisioning` now answers 409, says when the tag frees itself, and says that `refresh` (`substrat preview create --refresh`) replaces it now, stopping a create that is still running. A create that failed tries to mark its own leftover on the way out, so the retry after it normally re-forks at once as before. A leftover nobody marked — from a create that died without answering, or one whose mark itself failed — is reaped once it is 15 minutes old. `refresh` still replaces whatever is there. `substrat preview create`, when a retried create gets that 409, adds that the earlier attempt most likely died and that `--refresh` reclaims the tag now.
  - @substrat-run/contracts@0.130.1
  - @substrat-run/kernel@0.130.1

## 0.130.0

### Patch Changes

- Updated dependencies [65a0690]
- Updated dependencies [b53ecff]
- Updated dependencies [8236531]
  - @substrat-run/kernel@0.130.0
  - @substrat-run/contracts@0.130.0

## 0.129.0

### Patch Changes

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
- ba75c81: The request histogram and facets can read the router's Analytics Engine datapoints instead of scanning Workers Logs (#1904). The platform entry hands a routed request's operation, problem code and principal kind back to the router on `x-substrat-invocation-record`; the router writes them into its datapoint and strips the header. `createCfObservabilityReader` takes `requestsFromRouterSince`, the instant from which request reads come from the router's dataset; before it, and when it is unset, they come from Workers Logs as before. `invocationLevelOf` moves to `@substrat-run/contracts/invocation-record` and is still exported from the kernel.

### Patch Changes

- Updated dependencies [260fb5a]
- Updated dependencies [4a53af7]
- Updated dependencies [4ba2a52]
- Updated dependencies [f79e8ba]
- Updated dependencies [ba75c81]
  - @substrat-run/contracts@0.128.0
  - @substrat-run/kernel@0.128.0

## 0.127.0

### Minor Changes

- b6248b0: Every deployed vertical is now stamped by the platform. At upload, the control plane puts its own entry module in front of the vertical's bundle and wraps the default export with the kernel's new `withInvocationLog`, so each request writes its invocation line whether or not the vertical mounted `invocationLog`. The middleware still works and now steps aside when the platform has already stamped the request, so a request is logged once either way. A bundle built on an older kernel that writes the line itself is uploaded unwrapped. Operation routes and MCP tools read the platform's stamp when no middleware is mounted.

### Patch Changes

- Updated dependencies [2f1e5f5]
- Updated dependencies [b6248b0]
  - @substrat-run/kernel@0.127.0
  - @substrat-run/contracts@0.127.0

## 0.126.0

### Minor Changes

- 491dbb8: The tenant log reads now scale with traffic rather than with views (#1877). The request histogram, facet counts and log patterns are computed from cubes: counts for one app script and one span, grouped by tenant and every facet. Each closed span is counted once and kept, in a new `ObservabilityCacheDO` with one object per script, and only the open span is read live, so later viewers of any tenant read counts without a query. Every tenant log read is also scoped to the app's own scripts, which bounds what a query scans and counts only lines the app's script wrote. A telemetry timeout now reaches the caller as a 504 saying so. The routes and their response shapes are unchanged.

### Patch Changes

- c78e713: Restoring, forking, snapshotting or carrying a scope onto a new version now re-points only the scope-level grants of the scope the copy came from (#1869). Before, it re-pointed every stored grant whose object started with `scope:` in any letter case, so an entity-narrowed grant stored on an entity typed `Scope` or `SCOPE` (possible before #1856) became a grant on the whole destination scope. Such grants now keep their entity.

  A copy the platform exported itself (a fork, snapshot, preview, carry onto a new version, adoption or rebind) moves exactly the grants on its source scope and nothing else, so a carry, whose source is its destination, moves nothing. A copy a caller supplies (a restored backup, an uploaded file) does the same when it holds a grant on the scope it says it came from. When it does not, or names no source (as when `substrat scope restore` loads a local world), the old rule applies without case folding: `Scope:` and `SCOPE:` objects stay put, and an entity typed exactly `scope` still moves, since nothing tells it from a scope grant there (the write verbs refuse that type since #1856). A supplied copy that holds grants on its source and also on a third scope, neither its source nor its destination, is refused with a message naming them, and the target keeps what it held. In a platform copy such a grant authorized nothing where it came from, and it is left as it is. A dashboard upload passes the uploaded file's own `scopeId` as that source when it is a scope id, as a separate `sourceScopeId` beside the dump (the restore route and `ScopeHost.restoreScope` accept it), so an upload of another scope's export re-points exactly; the dump's own ids are unchanged. `/internal/restore` accepts an optional `sourceScopeId` and `exact` (refused together without a source), and the control plane sends them on every restore, adoption, rebind, preview fork and carry. A vertical built on an older `@substrat-run/vertical-host` ignores them and keeps the old rule until it is re-pushed.

  A kernel namespace (`principal`, `org`, `tenant`, `scope`, `role`, `connection`, `capability`, `system`, `vertical`, in any case) is now refused as an entity name by `defineEntities` and `emitModel`, as an entity type in a manifest's `entityRelations`, `attachmentTargets`, `liveTargets`, `searchables`, `lists` and `ui.entityViews`, and as an `entityGrants` shape in a pushed deploy manifest or a manifest published through `POST /verticals/:slug/versions` (a version already stored stays readable). So a module finds out when it emits its model or registers, not at its first `ctx.link`. A name that only starts with one, such as `scopeItem`, is fine.

  The connection-grant read-back (`connectionGrantsInScope`) now matches `connection:` and `granted:` case-sensitively, and the permission walk holds every tuple its readers return to the requested relation prefix exactly, so a relation spelled `Role:` expands no role.

  New exports: `RESERVED_NAMESPACES` and `isKernelNamespace` from `@substrat-run/contracts`, `repointScopeGrants` and `RepointSource` from `@substrat-run/kernel`, and `scopeRepointContractSuite` from `@substrat-run/contract-tests`.

- 5fdd720: The tenant log read shows each request once. Cloudflare's own record of an invocation is folded into Substrat's stamped line for the same request, and its CPU time, wall time and outcome move onto that row. A line the vertical wrote itself is never folded.
- Updated dependencies [6d57761]
- Updated dependencies [c78e713]
- Updated dependencies [e1526a0]
  - @substrat-run/contracts@0.126.0
  - @substrat-run/kernel@0.126.0

## 0.125.0

### Patch Changes

- Updated dependencies [e8d4860]
- Updated dependencies [9ebacee]
  - @substrat-run/contracts@0.125.0
  - @substrat-run/kernel@0.125.0

## 0.124.0

### Minor Changes

- ec342ef: The tenant log read now includes `ctx.log` lines (#1746, #1747). They carry their own tenant, scope and invocation, so they are read directly with every filter applied in the query, and appear once even when their invocation is expanded too. A new `template` filter answers one pattern's lines. `/observability/tenant-log-patterns` groups a tenant's `ctx.log` lines by the template they were written from, giving each template's count, share, level split and a small histogram. Grouping is exact on the recorded template: a pattern is the lines written from one template, and two call sites that share a template share a pattern. The Cloudflare reader answers it with one grouped calculations query plus a total. A reader without it answers 501.
- 02942e0: `GET /platform-requests/backlog` now also reports how many platform requests are still waiting (#1840). Until now it counted only the requests the platform had given up on, because a waiting request lives in its app's own storage and nothing indexed it across the fleet. The platform's scheduled sweep already visits every active app to deliver those requests, so each pass now records what it found as one sweep-run row: a new `platform-request` kind, unit `fleet`, with the pass's totals in a new `platformRequests` field. The route reads the newest of those rows and returns `pending: { count, asOf, floor }`, where `asOf` is when that pass ran. The count is only as fresh as the last pass. `pending` is `null` when no pass is on record, which is a different answer from `0`. `floor` is true when that pass could not reach every app, so the real number may be higher: an app whose drain failed, an app skipped because its migration failed (counted as `skipped` in the totals), or an app with no deployment to reach (`unreachable`). The existing fields are unchanged. An app cannot write this row: a batch of sweep results sent from an app's own storage that claims the `platform-request` kind is refused.
- 0f5b61c: Three tenant-grain request reads over the per-request record (#1746). `/observability/tenant-request-volume` gives per-level counts per time bucket over the whole window, `/observability/tenant-request-facets` gives the top values of each facet with every other filter applied, and `/observability/tenant-requests` lists the requests themselves. The facets are level, operation, principal kind, problem code, surface and status. All three take the same tenant, window and facet filters, so the histogram, the counts and the list always describe the same set. They are counted server-side over the whole window, where the old log read expanded at most 40 requests. Cloudflare may still sample a busy window statistically, and a count that was sampled comes back with `estimated: true`, so a caller can say it is approximate. Zooming is a narrower window at the same bucket count. The Cloudflare reader implements them with the telemetry API's calculations view. A reader without them answers 501.

### Patch Changes

- a469e04: `/observability/tenant-logs` refuses an empty `template` with a 400 instead of reading it as no filter and returning the app's whole log (#1747).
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

### Patch Changes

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

- caaf3a3: A tenant running a listed vertical another tenant published can read that vertical's versions, its channels and each version's registry, schedules, flow, model and assets again, so the app page shows the version it runs. Since the dashboard's credential became tenant-narrowed, these reads answered 404 to every tenant but the publisher. Ownership still decides who may push, promote or delete; a private vertical stays owner-only, and the migration SQL and prod history reads stay owner-only.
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

### Patch Changes

- bcb538f: `POST /verticals/:slug/versions` now parses `manifestJson` before storing it, and answers 400 naming the problem when it is not JSON or not a deploy manifest. Before, a string nothing could read was stored, and every later read of that version (registry, schedules, flow, model, assets, and the manifest rebuild promote and backout run) failed with a 500.
- 3a3338d: A version's SQL migrations are now stored apart from its deploy manifest. Reading a version no longer moves its SQL. Admitting, promoting, binding and serving a version read only the manifest, and the promote review reads the SQL on its own.

  `substrat push` sends the same manifest as before. The control plane takes the `migrations` field out when the version is published, stores each migration as its own row, and keeps the manifest without it. As before, `substrat push` leaves off a set over the limits (2000 migrations, 512 KiB of SQL) with a warning, and the deploy endpoint refuses one before anything is uploaded. A version published any other way with such a set, or with one not shaped like migrations, still publishes without it, and the promote dialog says the SQL is not available and asks for the acknowledgement.

  Versions pushed earlier are moved over in the background, a few at a time, and read correctly while they wait. A version pushed before manifests carried migrations still reads as "SQL not available", never as "no migrations". A directory restored from a backup taken before the move is moved again.

  `HostAdmin` gains `versionMigrations(actor, verticalSlug, versionId)`, which returns one version's migrations in the order the host runs them. It returns `null` for a version with none to show. Like `versionManifest`, it refuses a version of another vertical. Anything that implements `HostAdmin` needs the new method.

- Updated dependencies [0803833]
- Updated dependencies [1e326dd]
- Updated dependencies [3a3338d]
  - @substrat-run/contracts@0.122.0
  - @substrat-run/kernel@0.122.0

## 0.121.0

### Minor Changes

- fcfbbc3: The Apps page now opens on a health table. It lists every app, worst first, with its health verdict, the reason behind it, and its requests, error rate and p95 over the last 24 hours. Chips above the table filter by verdict and show how many apps have each one. Apps that are still installing, or whose install failed, show that state instead of a health verdict, and a failed install can be retried from its row. The card grid is still available from the view toggle. Observability → Pulse → Health shows the same table.

  The control plane's tenant metrics read accepts `grain=scope`, which returns one row per app. A p95 cannot be combined from per-surface p95s, so the per-app figure is grouped where it is read.

  The table loads every app before ordering them, not just the first page. When a team has more apps with traffic than the read covers (the busiest 200), an app past that shows "—" with the reason, never 0. `TENANT_METRICS_LIMIT` exports that cap. `grain=scope` groups by the app alone, so an app moved to another vertical during the window still gets one p95.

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

### Patch Changes

- Updated dependencies [a235648]
- Updated dependencies [6fc9950]
- Updated dependencies [48fea30]
- Updated dependencies [a6f4db1]
- Updated dependencies [45b927e]
  - @substrat-run/contracts@0.121.0
  - @substrat-run/kernel@0.121.0

## 0.120.0

### Minor Changes

- a82ab51: Add absolute, tenant-confined telemetry windows and dashboard drag-to-zoom with shareable time and filter state. Add accessible chart inspection, registration/promotion timelines, change-source coverage, and configurable log columns and details. Retain bounded log discovery and provider bucket resolution; promotion markers do not claim serving completion. Compact inputs now support accessible names and native field constraints.

### Patch Changes

- 96e0ad5: Exclude every preview-kind scope from production adoption and promotion rebinding, and return 409 for explicit preview adopt-serving requests, including already-pinned previews. Clean-room test environments now require explicit preview push or scope bind to advance instead of automatically following production. Existing production serving pins and their data are not repaired by this change.
- Updated dependencies [1de077d]
  - @substrat-run/kernel@0.120.0
  - @substrat-run/contracts@0.120.0

## 0.119.0

### Minor Changes

- bb10d6d: Staff can read every tenant's connection health in one call.

  `@substrat-run/contracts` adds `deriveConnectionHealth`, which turns a connection's recorded outcomes (`lastOkAt`, `lastErrorAt`, `status`) into one of `healthy`, `erroring`, `stale` or `never-used`. A connection with no recorded outcome is `never-used`, never `healthy`. It is `stale` once its last success is `CONNECTION_STALE_DAYS` (7) old. `deriveExpiryWarning` flags a known grant expiry within `CONNECTION_EXPIRY_WARNING_DAYS` (7). `toConnectionHealthEntry` projects a connection onto an explicit allow-list of fields (`connectionHealthEntry`, strict), so neither a credential nor `createdBy` or `scopes` can reach the row.

  `@substrat-run/control-plane-api` adds `GET /connections/health`, a staff and service read. Tenant and builder credentials are refused. It filters by `status` (the derived state), `provider`, `tenantId` and free text (`q`, matched before paging so it finds rows on any page). It is cursor-paged, ascending by connection id only; `order=desc` is refused. The response carries the summary counts (`expiring` for a grant ending inside the window, `expired` for one already past it), the stale and expiry windows it used, and connector dead letters counted per provider over the last seven days from the ops-failure record. A count that reaches the read's bound is marked `capped`.

- 84b5fe2: Every connector call now becomes one data point, so connection health has a trend and not only a last line.

  `@substrat-run/kernel` adds `connector-calls.ts`: the `ConnectorCallRecorder` interface, a no-op default, and `analyticsEngineConnectorCallRecorder`, which writes one Analytics Engine point per call and counts the writes it drops. The record is keyed by OpenTelemetry semantic-convention names: `substrat.tenant.id`, `substrat.vertical` (the slug), `substrat.connection.provider`, `error.type`, `http.response.status_code` and `http.client.request.duration` (in seconds). `error.type` is absent on success and otherwise one of a closed enum (`4xx`, `5xx`, `other_status`, `timeout`, `network`, `_OTHER`), so no field can carry a credential, URL, body or error message. `CONNECTOR_CALL_DATA_POINT_LAYOUT` publishes which Analytics Engine position holds each name, and only grows. `recordConnectionUse` also accepts optional `durationMs`, `status` and `timedOut`, and `settleConnectionUse` builds that settlement from a response or a thrown error.

  `@substrat-run/adapter-sqlite` and `@substrat-run/adapter-cloudflare` take an optional `connectorCalls` recorder, which defaults to the no-op. Each host records a call where it settles the health line, using the identity on the connection row. The call to the recorder is fire-and-forget: it is never awaited, and a throw is swallowed. The connection's `fetch` now times each call.

  `@substrat-run/control-plane-api` adds `GET /connections/calls?hours=&provider=`, a staff and service read of calls and errors per provider, bucketed and sampling-weighted, for up to seven days. Tenant and builder credentials are refused, and the route answers 501 until `createCfObservabilityReader` is given a `connectorCallsDataset`.

  The Scrive, Fortnox and Planima connectors time the calls they make on their own connections, so those calls carry a duration too.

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

### Patch Changes

- 29ec599: `GET /connections/health`'s free-text `q` filter no longer substring-matches a connection's or tenant's id. Ids are Crockford-base32 ULIDs — a short, common needle can land inside one by chance, and two ids minted in the same millisecond share a monotonic prefix, so one hit there matched every row born that millisecond (#1716). `q` now matches only the fields the console's search box promises — provider, vertical, label, account and last error — plus an exact, whole-id match (case-insensitive) so pasting a connection id still finds its row.
- bb882cf: A push to an existing preview now brings the preview's data with it. Each pushed version of a hosted vertical is its own deployment with its own storage, and re-pointing a preview at the new version used to leave its data behind. From the second push on, the preview served the new code against an empty store. The control plane now copies the preview's data into the new version's deployment first, and re-points the preview only once the copy has landed. If the copy fails, the preview stays on the previous version with its data, and re-running the push tries again. `scope bind` does the same for a scope that runs on its bound version's own deployment, such as a long-lived test environment forked from prod. A write made to the preview while the push runs may be lost, and `preview create` says so in a `Data:` line when it moved data (#1710).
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

### Patch Changes

- Updated dependencies [030fafd]
- Updated dependencies [56a931b]
- Updated dependencies [429cc84]
  - @substrat-run/contracts@0.118.0
  - @substrat-run/kernel@0.118.0

## 0.117.0

### Minor Changes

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

- 224c9f6: The dashboard now holds a credential that can only reach your own team, and the platform refuses anything else.

  Until now the dashboard presented one platform-wide credential to the control plane and narrowed itself to your team in its own code. The narrowing was real, and it was a promise the dashboard made about itself: nothing on the other side checked it, so it held exactly as long as every one of the dashboard's ninety-odd calls named the right team.

  It is now a property of the credential. The control plane mints a **tenant token** per team, the dashboard presents that, and the plane refuses a request that names another team — in the path, in a query, in a body, or in the tenant header a caller sends alongside. Routes the dashboard does not use are refused outright rather than reachable, and routes whose answer is a fact about a vertical or a hostname are narrowed by who owns it. The reads that used to return the whole fleet and get filtered in the dashboard — invocation metrics, log lines — are narrowed before they leave the plane, so another team's numbers no longer cross the seam at all.

  The platform credential stays for exactly one thing: asking the plane to mint that per-team token. Minting is refused to a tenant token itself, so a credential can never widen its own reach.

  What has **not** changed is who an action is recorded as: the admin log still names the dashboard rather than the person who clicked. The tenant token carries no actor at all, so nothing about it can change that; naming your own admin is a separate change to what an audit row may hold.

  **Operators:** set `TENANT_TOKEN_SECRET` on the control plane (a dedicated value — not the push-token secret, not the platform secret) and deploy it **before** the dashboard. A dashboard pointed at a plane that cannot mint says so rather than falling back to the old credential.

### Patch Changes

- 4ef164c: A promote of a listed vertical now re-runs provisioning on its installs, so what a new
  version's `onProvision` sets up reaches the installs that already existed.

  The sweep's provision reconcile (#1172) compared a scope's receipt with its bound version. A
  listed vertical's promote re-serves every install in place but moves none of their version
  pointers, which belong to each tenant and move when that tenant presses Update. So the phase
  never saw those installs: a new service principal, a site registration or a place on the
  sweeper roster never reached them. The phase now compares against the version that RUNS on
  the scope (`runningVersionOf`): for a scope on its vertical's serving script, the version
  the script serves. Tenants' version pointers are not touched, so Update is still offered.

  - **Paced.** At most `provisionReconcileBatch` scopes per pass, default 50, set on the
    control plane as `PROVISION_RECONCILE_BATCH` (`0` pauses the phase). The rest are reported
    as `deferred` and reached on later passes. Each pass starts its window at a random point
    in the behind set (`provisionReconcileRng` injects it), so installs that fail every time
    cannot keep healthy ones waiting.
  - **Forks never.** The phase keeps only primary scopes, via the now-exported
    `isPrimaryScope`: no `forkedFrom`, and not `kind: 'preview'`. A PR preview is a restored
    copy of production data.
  - **`unsupported` apart from `failed`.** A vertical with no `/internal/reconcile` answers 501. `reconcileScopeFn` may resolve `'unsupported'` for it, which is counted, reported with
    up to 50 scope ids, not marked and not listed as an error.
  - **The receipt names what ran.** A reconcile records the version of the deployment it
    actually reached (`versionReachedAt`, from the rung of the resolution ladder that chose
    it). The console's **Re-run provisioning** records that. The sweep passes
    `reconcileScopeFn` the version it will record (`expected`), and the control plane refuses
    to reconcile through a deployment that runs anything else. If the serving ref doesn't
    resolve and the ladder falls back to the bound version's deployment, the scope never looks
    repaired while the served version's hook has not run.

- 0f13c41: `GET /observability/tenant-logs` takes an optional `invocationId`, and answers with only the log lines of that one call.

  The id is the one the platform stamps on a call's log line and on every event the call recorded, so a caller holding an event can now ask for what the same request _wrote_, beside what it recorded. It narrows within the caller's own tenant and never past it: an id that belongs to another tenant matches nothing here. A value that is not a ULID is refused with a `400`, and leaving the parameter out is the read it always was.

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

- b935471: `ControlPlaneClient.identityTenants(externalId)` — the builder studio's membership read (`POST /internal/builder/identity-tenants`): the tenants a login builds for, each flagged with whether it holds the `builder` entitlement. Additive: a new method and two new exports (`identityTenantsResponse`, the schema the answer is parsed with, and its `IdentityTenant` type); nothing existing changes.

  The answer is parsed rather than cast, and a failure is raised as `ControlPlaneError` like every other client call — a refusal carries the plane's problem-document `detail`, and a body of the wrong shape (a renamed `entitled`, an `{ error }` answered with a 200) throws `identity-tenants returned an unexpected shape: …` naming the field that was wrong, never the body. The studio read this as `${status} ${text}` by hand and never saw the document; it now uses the client.

- e99332e: `redrainEvents` can now answer how many rows a window holds without reopening any of them: `countOnly: true` on its input, absent everywhere else, so the verb behaves exactly as before for every caller that does not ask. The count is UNBOUNDED where the reopen is batched at `REDRAIN_BATCH` — an aggregate materialises no rows, so it answers for the whole window in one call rather than the first batch of it.

  A count leaves an **access-log** row, because it is a `HostAdmin` read and K-24 takes all reads rather than a chosen subset — the window it named and the number it found, so "who counted this tenant's outbox" has an answer. What it writes no row in is the **admin** log: those two receipts exist because a reopen is a second egress of a tenant's payloads, and a row claiming a redrain on a scope that was only counted would be a false statement in the log that is the evidence.

  The transport keeps the two apart by PATH rather than by a flag, at both hops where the peer is deployed on its own clock: `POST /tenants/:tenantId/scopes/:scopeId/redrain-count` on the control plane and `POST /internal/redrain-count` on a vertical. A `countOnly` field on the existing routes would be stripped by an older deployment's Zod boundary, which would then reopen the window and answer with a number shaped exactly like the count that was asked for. A path it does not serve refuses instead, with the rows untouched.

  `pnpm lake:redrain --drained-before=… --dry-run` therefore prints real per-scope totals and a fleet total, in place of the paragraph saying it could not know (#1545).

### Patch Changes

- 77f0c1d: `ControlPlaneError` takes an optional third constructor argument, `probe` — the provider's own answer when the plane refused a connect because the credential was rejected upstream (#605, 422). Additive: every existing `new ControlPlaneError(status, message)` is unchanged, and `probe` is `undefined` unless a caller passes one. The dashboard declared its own class of the same name to carry exactly this field; it now imports this one instead of keeping a second copy.
- 72d3736: The `deploy refused:` refusal carries its own code, and `mapError`'s `CODE_PATTERNS` table loses its row — 21 rows to 20 (#113 phase 5). `assertSandboxContract`'s one throw site now says `substratError('forbidden', …)`, so the 403 comes from the throw's declaration rather than a regex over its prose. The message is byte-identical and the response is unchanged — same 403, same detail.

  This is the first family whose throw is not in an adapter: it lives in this package, on the coordinator, with no Durable Object hop to fold its `name` into the message. An untyped `deploy refused:` sentence now falls through to the generic 500, which is the point, and the sandbox-contract unit cases assert the code on every refusal branch rather than the sentence alone.

- 70c1dc7: `mapError`'s `CODE_PATTERNS` table loses its `was rejected — publish a new one` row — 19 rows to 18 (#113 phase 5). Both adapters now throw that refusal typed as `conflict`, so the code is read from the declaration one branch earlier and the row had nothing left to match. The response is unchanged — same 409, same detail — and every other row is untouched. An untyped throw of the same sentence now falls through to the generic 500, which is the point, and a new case pins both halves.
- 93710da: Deleting a vertical that still backs an ARCHIVED scope answers **409 with the refusal that names the way out**, where it used to answer a generic 500 saying `internal error`.

  `deleteVertical` refuses twice, and `mapError`'s `CODE_PATTERNS` row read `/still backs \d+ scope\(s\)/` — which the archived sentence ("still backs 1 archived scope(s) — reap or restore them first") never matched, because the word `archived` sits between the digits and `scope(s)`. No other row caught it, so an operator who archived an app and then deleted its vertical was told nothing at all. Both adapters now throw that refusal typed, the 409 is read from the declaration one branch earlier, and the row is deleted — 20 rows to 19 (#113 phase 5). The LIVE variant's response is unchanged, and every other row in the table is untouched.

- b9d6a7b: `mapError`'s `CODE_PATTERNS` table loses its `unknown version` row — 22 rows to 21 (#113 phase 5). Both adapters now throw that refusal typed, so the code is read from the declaration one branch earlier and the row had nothing left to match. The response is unchanged — same 404, same detail — and every other row in the table is untouched. The row could only go after the throws were typed: an untyped `unknown version` now falls through to the generic 500, which is the point, and a new case pins both halves.

  The table's header now also records what decides whether a row CAN go, so the next person does not have to re-derive it: the throws must live on the COORDINATOR. A `substratError` raised inside a Durable Object — `scope-do.ts` or `control-plane-do.ts` — arrives here as a plain `Error` whose message has grown a `Substrat.<code>: ` prefix, because workerd folds `name` into the message and resets it. Typing a DO-side throw today therefore loses the code _and_ rewrites the sentence, and roughly half the remaining rows are waiting on the `{ ok, error }` envelope rather than on attention.

- ebe283f: `mapError`'s `CODE_PATTERNS` table loses its `unknown vertical` row (#113 phase 5). Both adapters now throw that refusal typed, so the code is read from the declaration one branch earlier and the row had nothing left to match. The response is unchanged — same 404, same detail — and every other row in the table is untouched. The row could only go after the throws were typed: an untyped `unknown vertical` now falls through to the generic 500, which is the point, and a new case pins both halves.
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

- 2fc7187: A dropped Tier-2 lake table can now be rebuilt without losing history.

  The drain stamps `drained_at` on every outbox row it ships, and until now the stamp was one-way. That mattered as soon as a lake table had to be dropped: a Pipelines stream cannot change its schema in place and a sink refuses to write to an existing table, so adding a column means a new table. Dropping the old one did not clear the stamps, so every event already shipped became history the drain would never offer again, and the new table started with a silent hole behind it.

  `HostAdmin.redrainEvents(actor, tenantId, scopeId, { drainedBefore })` clears the stamp on rows stamped strictly before an instant, so the ordinary drain ships them again. The instant is required and is the whole safety property: clearing every stamp would also reopen rows already shipped to the rebuilt table and write them there twice. Strictly before, because a row stamped at exactly that instant went to the new table. An instant in the future is refused outright, wherever the call comes from: it would clear the stamps on rows the drain shipped _after_ the rebuild, which is the double-write the required instant exists to prevent.

  It is delegated to the vertical's deployment like the stamp it undoes, and exposed on the control plane as a staff/service-only route. Each call reopens a bounded batch rather than the whole window at once — the outbox is never pruned, so on a long-lived scope "every stamped row before an instant" is unbounded work, and one oversized attempt would fail and keep failing, leaving the scope that most needed reopening unable to finish. The call reports how many rows it reopened, and the caller repeats until that is zero; `pnpm lake:redrain` does this per scope, and the route says whether more remain so a single request is never mistaken for a finished window.

  The audit trail is written in two parts, because the reopen and the record of it are separate writes. An **intent** row goes down before anything is reopened, naming the window: if the process dies in between, the attempt is still on the record — a retry would find the stamps already cleared, reopen nothing, and otherwise have had nothing to report. An **outcome** row follows only when rows actually moved, so re-running over a window already reopened still leaves no receipt claiming work it did not do. A second egress of a tenant's payloads is exactly what the audit log must not lose track of.

  `scripts/lake-redrain.mjs` (`pnpm lake:redrain`) walks every active scope with it and is safe to re-run.

  `scripts/lake-provision.mjs` now authenticates with its own `CF_LAKE_ADMIN_TOKEN` rather than `CF_API_TOKEN`. `CF_API_TOKEN` is pushed to the running control plane as a worker secret, so widening it would hand deletion of the audit lake to anything that compromises the plane. After creating a stream it prints the new id directly and the full rebuild sequence including the re-send, and it no longer prints "has no snapshots — nothing committed" directly below a warning that snapshots are being discarded.

- 450f971: The Tier-2 sink measures UTF-8 bytes, and ships each row's size so per-tenant volume is answerable.

  `JSON.stringify(row).length` counts UTF-16 code units, not bytes. Ordinary Swedish text measures about 13% under its real UTF-8 size and a three-byte character measures at a third of it — while Cloudflare's 5 MB ingestion ceiling is in bytes. Measuring a byte budget with a code-unit ruler means a batch can pass the check locally and be rejected remotely, and a rejected batch is a scope that never drains: the next pass rebuilds exactly the same one. `TextEncoder` is the web-standard UTF-8 encoder and works identically in Workers and Node.

  The same ruler now produces a `bytes` column. Every tenant's events share one parquet file — a Data Catalog sink cannot partition — so R2 reports no per-tenant storage, and summing that column per tenant is the only honest per-tenant measure the lake can offer. Sum it over deduplicated rows: delivery to the lake is at-least-once, so a batch whose later chunk failed re-sends the part that already landed, and totalling those rows as they sit would bill a tenant for the platform's own retry. The lake is keyed by event id, which is exactly what makes that collapsible — the sink's documentation carries the query. It counts the row **as shipped**, not as stored: parquet is columnar and zstd-compressed, and a tenant's share of a shared compressed file is not attributable to them anyway. Billing on logical volume is the more defensible basis for exactly that reason — it does not move when compaction runs, or when an unrelated tenant's data happens to compress well.

  The column measures the event's data and excludes itself, because the alternative is a fixpoint: writing the number changes the length that produced it.

  `tools/lake-schema-emit.mjs` gains a third category for this. The two it had are about which outbox columns travel; `SINK_COMPUTED` is for facts about the shipment that only the shipper knows, appended after the derived fields and exempt from the drift check — since the whole point is that the outbox does not have them.

  `scripts/lake-provision.mjs` gains `--discard-history=<account>/<bucket>/<namespace>.<table>`, the deliberate override of the snapshot gate. The gate exists because dropping a table with snapshots destroys exact history, but there is a legitimate case — a lake days old whose schema needs a column — and Cloudflare offers no other route, since a stream's schema cannot be updated and a sink refuses to write to an existing table. It takes the lake's own identity — account, bucket and table — as its value rather than being a bare `--force`: it cannot be typed from muscle memory, cannot be reused against a different account (the table name alone is the same string everywhere, so it would have confirmed nothing about _which_ lake was being dropped), and a reviewer reading it in a runbook sees exactly what was destroyed. An unreadable snapshot count still refuses — it accepts a known loss, not an unknown one.

  The provisioning output now also spells out the three steps a new stream id requires, because a stale id means the control plane ships to a stream that no longer exists, silently.

### Patch Changes

- 876b958: The tenant log view labels a 501 as `capability absent` at `info` level instead of rendering it as a red error row, and an error read no longer selects 501 invocations. A 501 is a vertical saying a version does not declare a capability, which the failure record already treats as a refusal rather than a failure (#1345).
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

- 55d7da4: The `EventSink` seam gets its Pipelines implementation, and both implementations get exported.

  `createPipelinesEventSink` binds the drain to a Workers `[[pipelines]]` stream — kernel-design §5.3's Cloudflare row for event transport, "Pipelines → Iceberg/R2". A binding rather than the stream's HTTP endpoint: the endpoint needs a Workers Pipeline Send token, and a credential that ships the audit spine is one more thing to store, rotate and leak.

  Three shape changes at the seam, each forced by the stream's declared schema rather than chosen. `entity` flattens to `entity_type`/`entity_id`, because the envelope holds one ref while the outbox has always held two columns. `occurredAt` becomes epoch milliseconds, because the spine stores ISO 8601 text and the column is a millisecond timestamp. And absent optional fields are stated as `null` rather than omitted, because JSON drops an `undefined` value entirely and a row missing a declared column is a rejected row, not a tolerant one.

  Batches are packed by **bytes**, not by row count. Cloudflare's ceiling is 5 MB per ingestion request while the drain's budget is a row count, so a scope emitting fat payloads reaches the limit in far fewer rows than one emitting thin ones — a count-based split would work right up until a vertical started attaching documents. The budget is set deliberately under the ceiling, because `JSON.stringify` here and the encoder on Cloudflare's side need not agree byte for byte, and a batch rejected for being a kilobyte over is a scope that never drains again.

  A single event larger than a whole request throws rather than being skipped: skipping would drain the scope past a row the lake never received, and `drainedAt` would then claim exact history with a hole in it.

  `createR2EventSink` is now exported too. It has been written and tested since the seam landed and was never on the package's surface, which is why nothing could bind it — the drain phase has been complete on both adapters and unreachable from any deployment.

- d22eb68: An app's logs can now be read for an exact window rather than only the last few hours, and
  the Observability chart's time axis became a cursor for it. Click a bar, or one of the
  glyphs drawn over the chart, and the Logs and Events panels below narrow to the minutes
  around that instant — the chart shades the window it is showing, a chip in the header says
  which minutes those are, and the link in your address bar carries them, so a chart you
  share opens on the minute that was worth sharing instead of on whatever happened since.
  Clearing the cursor puts the panels back on the page's own time range.

### Patch Changes

- Updated dependencies [c697b15]
- Updated dependencies [db6a96f]
- Updated dependencies [221f94a]
- Updated dependencies [79308fb]
- Updated dependencies [f4d12b7]
  - @substrat-run/contracts@0.112.0
  - @substrat-run/kernel@0.112.0
  - @substrat-run/psl@0.2.5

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

- 39d1236: `tenantMetricsSeries` joins `tenantMetrics` on the observability seam (#1447): the same tenant-grain traffic, bucketed over time, one series per installed app, each bucket carrying requests, errors and the weighted P50/P95 latency, accepting a list of scopes (up to `TENANT_SERIES_SCOPE_CAP`) so "all my apps" is one read. The Cloudflare reader answers it from the router's Analytics Engine dataset — the only place the tenant dimension exists — and a new `GET /observability/tenant-metrics-series` route serves it, 501 when the reader cannot bucket. Additive: an optional seam method and a new route, nothing existing changes shape.

### Patch Changes

- Updated dependencies [f08bfc4]
- Updated dependencies [aaafae3]
- Updated dependencies [1b2506c]
  - @substrat-run/contracts@0.111.0
  - @substrat-run/kernel@0.111.0

## 0.110.0

### Minor Changes

- d05689d: Declared-vs-observed findings: the platform now knows what an app **promised** to do, and can say where that differs from what it has actually done.

  A push carries a new piece of metadata — every event type each module declares it emits or consumes, tagged with the module that declared it. That fact previously existed only inside a module manifest in the bundle, so nothing outside the running code could ask "what is this app supposed to produce". With it, an app's dashboard reports a handful of gaps that no traffic-sampling tool can find, because they are gaps where nothing happened: an event type a module declares and has never recorded, a handler that has never had anything to do, a provider the app is set up to use that nobody has connected, and one that is connected but no longer usable.

  Every one of these is a statement about declarations, not a fault, and the wording says so. A provider with no connection is described as work that waits rather than work that fails, because that is what actually happens — connecting it later releases whatever has queued up behind it. Required capabilities the platform binds itself, like an OIDC issuer, are not reported as unconnected providers.

  Two cases deliberately report that they cannot answer instead of answering wrongly. An app running a version pushed before this metadata existed says so, rather than appearing to declare nothing at all; and if an app has recorded more distinct event types than can be compared in one pass, the event findings are withheld rather than calling a type dead because it fell off the end of a list.

  An app whose modules declare no events at all is a third thing, and it now reads as itself: it declares none, which is a fact, rather than as a version too old to ask. It keeps its provider findings, which never depended on declared events. And where either side of the comparison had to be cut short, the card's counts say so rather than printing a partial number as a total — a findings view may not claim to have checked what it never saw.

- 44e13d2: The flow map: an app's Model tab now draws the whole wired app, not just its entities.

  Top to bottom: what starts work (the request path, and each declared schedule with its cadence), the modules that do it, the events they carry, and the providers and hosts they are permitted to reach. The arrows are declarations — which module emits a type, which one handles it — so a path that exists and has never run is drawn rather than missing. That is the inversion worth having: a map inferred from traffic can only show what has happened, and the interesting thing is usually what has not.

  Event nodes carry what the app has actually recorded, so the map is read at a glance: a number, or a dashed outline meaning declared and never yet seen. Connections are coloured by whether they are usable, keeping a lapsed credential apart from one that was never created — different fixes.

  Four things the map declines to draw, because nothing it reads can support them. There is no operation band: a push declares which _module_ emits a type, never which operation inside it, so the map does not invent one. For the same reason the request path is drawn unattached — which module answers a request is an operation-level fact, and an arrow to every module would say requests reach them all, which is untrue of a module that only handles events or only runs on a schedule. Nothing links a provider or an outbound host to a particular module, because those are declared by the app as a whole — membership of the band is the whole fact. And where an app has recorded more kinds of event than can be counted in one pass, the uncounted ones say "not counted" rather than showing a zero that would read as silence.

  Where an app declares more than the platform carries with a version, the map says so: whole nodes are then missing, and unlike a missing count a missing node leaves nothing on screen to notice.

  Every event node is a link into the event explorer, already grouped on that type — the picture is a way into the data, not a picture of it. And the whole map has a text equivalent for screen readers: every node with its counts, its silence and what it reaches, carrying the same links, because an SVG announced only by its heading is a diagram nobody can read.

  The map is a projection and stays one: nothing on it can be moved, edited or saved.

### Patch Changes

- a195037: The denial-log filter has one encoder. `denialFilterParams(filter)` and its URL-suffix
  form `denialQuery(filter)` now ship from `@substrat-run/contracts`, beside the
  `denialFilter` schema they serialize, and every client uses them instead of its own copy
  — the control-plane client, the platform's vertical client (the hosted branch of the same
  two reads, which adds `scopeId`), and the admin console. A field added to the filter now
  reaches every caller instead of only the ones that remembered to copy the line. The
  control-plane client also drops the dangling `?` it appended to an unnarrowed denial read.
- cb88aa1: One reading of a failed control-plane response. `problemDetail` in `@substrat-run/contracts`
  reads the sentence a failure carried — the RFC 9457 `detail`, the deprecated `error`
  duplicate, a relayed `message`, then the stable `title` — and answers `undefined` rather
  than a fabricated one, so the caller keeps its own fallback. The four clients that each
  restated that fallback now share it; the one that read the deprecated duplicate alone no
  longer shows a status line in place of the reason a request was refused.
- Updated dependencies [a195037]
- Updated dependencies [8758949]
- Updated dependencies [d05689d]
- Updated dependencies [0257dbd]
- Updated dependencies [cb88aa1]
  - @substrat-run/contracts@0.110.0
  - @substrat-run/kernel@0.110.0

## 0.109.0

### Minor Changes

- 6999cad: The event explorer is on screen (#1239 stage 1). An Events panel on the app's
  Observability tab groups the app's own events by a dimension — type, operation,
  actor, version, entity type, PII class — or by any top-level payload field
  (nested paths are a deliberate v1 omission), narrows them to one event type and
  a window, and counts them. "Which operation emits most of
  this", "which version were these under", answered on what the spine already
  holds.

  `facetEvents` landed as a kernel helper with no caller; this is the path to it:
  the vertical's `/internal/facets`, a control-plane route delegating like the
  history read, and the dashboard's own read.

  Two things the view states rather than implies. **An erased payload is not a
  missing value** — grouping by a payload field over a shredded event yields the
  same null a never-present key does, so the erased count is shown beside the
  buckets instead of folded into a "no value" row, and a distribution over
  redacted history cannot read as complete. **A truncated result says so** — the
  bucket list is capped, and a tail that exists but is not shown must not read as
  a tail that does not exist.

  Grouping applies on submit rather than per keystroke: every query is a scope
  read, and a half-typed field name is a query nobody asked for. The chosen window
  is resolved at submit too, so the counts on screen stay an answer to the question
  that was asked.

  What stage 1 does not yet carry, and #1239 stays open for: filtering by a
  dimension's or a payload field's VALUE (the narrowing today is event type plus
  the window), and counts over time — a facet is one total per bucket, not a
  series.

- 4fc7db2: The event drain runs (#1334, ingest complete). `EventSink` joins `AccessLogSink`
  as a kernel-named seam the platform binds an implementation to, the sweep gains
  an event-drain phase over every active scope, and `createR2EventSink` writes the
  batches as partitioned NDJSON.

  The order is the safety property, and it is the same one the access-log drain
  already documents: read the oldest undrained events, ship them and let the sink
  confirm durability, and only then stamp `drainedAt`. Reversing the last two would
  mark events as shipped that never left — and unlike the access log nothing
  downstream would notice, because the stamp is the only record of what the lake is
  supposed to hold. A repeat is the acceptable failure; a silent hole is not.

  Absent a sink, no scope is drained — the same "absent is a supported answer"
  shape `accessLogSink` and `recordSweepRun` already have. One scope's failure is
  reported and never stamps, so its events are taken again next tick, and a scope
  whose batch fills the budget is reported rather than looped so one busy scope
  cannot starve the pass. Nothing is pruned: the outbox still serves consumers,
  replay and `readHistory`, so the stamp buys knowing what has left, not deletion.

  This establishes durable Tier 2 ingestion. It does **not** bound scope storage:
  nothing is deleted from `_substrat_outbox`, which still serves consumers, replay
  and `readHistory`, so a scope's events keep accumulating exactly as before. What
  the stamp buys is knowing what has left; a retention policy is a separate
  decision that has not been made.

  **NDJSON to R2 rather than Pipelines-to-Iceberg for v1, deliberately.** §5.3
  settles that "Iceberg is the contract, the query engine is replaceable" and
  leaves R2 SQL's fitness open pending a benchmark, so this uses a bucket the
  platform already operates without committing the ingest path to a product
  decision nobody has made. Objects are partitioned by tenant, scope and the UTC
  day each event OCCURRED — a batch spanning midnight is split, so a `day=`
  partition never contains another day's events. The drain is at-least-once by
  design, so a reader deduplicates on event id.

- 62f4e87: A team can now read the traffic and logs of an app they installed, even when the vertical
  it runs is published by somebody else.

  Observability was keyed on the deployed script, and one vertical's script serves every
  team that installed it — so those numbers belong to the vertical's builder, and an
  installed app's Observability tab could only say so. That is true and it is not an answer
  to "how is my app doing", which is a question about the installation rather than the code.

  The new tenant grain is keyed on `(tenant, scope)`: the requests the router dispatched to
  one app, and the lines that app's vertical wrote while serving them. Two teams running the
  same vertical see two different pages, with no overlap.

  Two pieces:

  - `invocationLog()` (`@substrat-run/kernel`) — a vertical mounts it as its first
    middleware, giving it the same `ROUTER_SECRET` and `ALLOW_DEV_NODE` its own routing
    uses, and it writes one structured line per invocation carrying the tenant and scope
    the router asserted. The assertion is VERIFIED, never read off the header: a stamped
    line is what the read path treats as proof that an invocation was a given tenant's, so
    an unverified one would let anyone who can reach the script put chosen text on another
    tenant's dashboard. A mount that can verify nothing writes nothing, and the gate
    refuses it. The path is recorded **without its query string**, since an
    OIDC vertical carries `code` and `state` there and an invite flow carries a single-use
    token. A line is written only when the router asserted a tenant, so there is never a
    line that could be attributed to the wrong one.
  - `tenantMetrics` / `tenantLogs` on `ObservabilityReader` — optional, like the other
    backend-dependent reads, and 501 when absent rather than returning an empty array that
    a caller would draw as "your app served nothing". `tenantId` is not a widenable filter:
    it is the narrowing, and the seam has no "all tenants" spelling.

  The Cloudflare reader takes the router's Analytics Engine dataset as `routerDataset`, with
  no default: the environments write to different datasets, and a default is the spelling
  that has one of them quietly reading the other's traffic. Naming none leaves `tenantMetrics`
  off the reader entirely, so the route says 501 instead of answering with the wrong numbers.

  An error read looks for all three shapes an error arrives in — a failed response, a crash
  that escaped the error envelope (which carries no status at all), and an error logged by a
  request that still answered 200. The last of those is found by searching error lines
  account-wide and keeping only the invocations whose stamped line names this tenant, so it
  widens what a team can find about their own app without widening what they can see.

  A vertical picks this up on its next push. Until then its app shows traffic (which comes
  from the router and needs nothing from the vertical) and no logs; the empty state says
  which of the two it is looking at.

### Patch Changes

- Updated dependencies [7aa3ea5]
- Updated dependencies [1e175ce]
- Updated dependencies [4fc7db2]
- Updated dependencies [62f4e87]
  - @substrat-run/contracts@0.109.0
  - @substrat-run/kernel@0.109.0

## 0.108.0

### Minor Changes

- 719f993: The shared control plane grows the runtime membership seam (#1343, step 2).
  Service-only routes for assigning and revoking an already-defined role, and for
  creating and listing a tenant's orgs, with the matching
  `TenantNarrowedControlPlane` methods.

  The line these sit on the far side of matters more than the routes. `defineRole`
  says what a role MEANS — a permission change, and the permission diff is a human
  checkpoint (D-22/D-29) — so it still gets no route, and `roleDefinition`'s own
  contract already says role writes are deliberately absent from this surface.
  ASSIGNING an already-defined role is a different act: per-principal, runtime, the
  same shape control-plane.md §4.5 already treats as a console concern rather than
  a checkpoint artifact, and `unassignRole`'s contract anticipates exactly this
  caller ("the dashboard's manage-members check").

  Service/staff only, absent from `BUILDER_ROUTES`: a builder must no more assign
  itself a role than write the directory that authenticates builders. The whole
  node comes from the PATH — assignments are TENANT-LEVEL, which is what a team
  membership is, and a body naming a scope is refused rather than stripped.
  Pinning only the tenant would pin nothing: a node carrying a scope is written to
  that scope's Durable Object directly, with no tenant cross-check below it. A
  scope-level surface, if ever needed, wants its own route under
  `/tenants/:tenantId/scopes/:scopeId/role-assignments`, deriving the node from the
  path after the K-3 cross-check every other scope-addressed route performs.

  Nothing switches over yet — the dashboard still reads and writes its own
  directory. This is the seam that has to exist before it can stop.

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

- 9ee7ed7: A masked scope pull no longer exports a person-ish role label verbatim (#1369).

  The sweep behind `substrat scope pull --masked` was always table-agnostic — a vertical's
  tables, an engine's tables and the `_substrat_*` spine are judged by one column-name
  heuristic — but the heuristic had no pattern for the label an engine puts a human's name
  in. So `party_label` and `signatory_label`, and the `parties[].label` a fat event payload
  spells them as inside `_substrat_outbox.payload` or a platform-request intent, came back
  as real production text in a dump whose whole promise is that it holds none.

  `<role>_label` now reads as PII and is pseudonymized like every other person field: the
  engine's own row and every payload that quoted it agree, and a label holding an email
  address comes back as an address rather than as a name. Deliberately narrow — a bare
  `label`, `status_label`, `size_label` and the `party_kind` / `party_ref` siblings a
  consumer branches and joins on are untouched, because masking those breaks the copy
  instead of protecting anyone.

  `docs/architecture/preview-and-snapshots.md` §6 now also states what `--masked` reaches,
  what a name-based heuristic cannot reach at all, and that the generator's salt is stable
  across pulls only when the deployment sets `MASK_SALT` — absent, each export mints a
  fresh one.

- Updated dependencies [5e80e5f]
- Updated dependencies [5cf7ae4]
- Updated dependencies [44b53e4]
  - @substrat-run/kernel@0.108.0
  - @substrat-run/contracts@0.108.0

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

### Patch Changes

- Updated dependencies [bf9490a]
- Updated dependencies [4a6c4c3]
  - @substrat-run/kernel@0.107.0
  - @substrat-run/contracts@0.107.0

## 0.106.0

### Patch Changes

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

- Updated dependencies [5201683]
  - @substrat-run/kernel@0.105.0
  - @substrat-run/contracts@0.105.0

## 0.104.0

### Patch Changes

- Updated dependencies [dd999a9]
  - @substrat-run/contracts@0.104.0
  - @substrat-run/kernel@0.104.0

## 0.103.0

### Minor Changes

- 0c548db: `createControlPlaneApi` accepts an optional `cliAdvisory: { minVersion?, latestVersion? }` and stamps `x-substrat-cli-min-version` / `x-substrat-cli-latest-version` on every response when configured — the headers the CLI has read since its version advisory shipped, which no server emitted until now (#971). The two header names are exported as `CLI_MIN_VERSION_HEADER` / `CLI_LATEST_VERSION_HEADER`. Unconfigured, nothing changes.
- adf6bfb: A vertical can start a provider consent round for its own user (connections.md §3.5.3). The credential relay only serves a provider whose credential the tenant admin already holds; one that mints a credential at the end of a browser consent round could be connected from the dashboard alone, which is no use to a bookkeeping bureau whose staff work in the vertical, connect a client company most weeks, and have no dashboard account.

  `requestConnectUrl` (vertical-host) POSTs the new `/internal/connections/connect-url` relay behind the vertical's own `ctx.check`, and gets back a URL to redirect its user to. Consent, exchange, sealing and the upsert all stay on the platform origin that owns the provider's one registered `redirect_uri` — the vertical never sees the client credentials, the code, or the token. The connection is stamped `createdBy` the authorizing tenant principal, the vertical is re-derived from the directory rather than taken from the caller, and a `returnUrl` must be a hostname the calling scope is bound to. `signConnectState` / `verifyConnectState` (kernel) are the signed state the minting and verifying workers share.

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
- de6d680: The issues store gets its HTTP surface (#1233). `GET /issues` lists the
  fingerprint-grouped failure classes — status/operation/code filters, no cursor
  by design (grouping IS the compression; `limit` bounds the read). `PUT
/issues/status` records the staff verdict: resolve, ignore, or reopen — the
  fingerprint rides in the body because it embeds U+001F by construction, and
  `regressed` is refused at the schema (it is ingest's word only). Both routes
  are staff-only: an issue is a fleet-scoped aggregate with no tenant column, so
  the forced-filter posture cannot narrow it — a builder's per-app view derives
  from their tenant-forced `/ops-failures` instead.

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
- 374ea2e: The sweep record gets its read path (#1232 PR 2). `GET /sweep-runs` serves the
  `_substrat_sweep_runs` rows with every filter the store supports — kind, unit,
  outcome, tenant, scope, vertical, connection, a time window, and the ULID
  cursor — tenant-narrowed by the forced-filter pattern (a builder's tenant comes
  from the principal; staff read fleet-wide, the console's later view) and
  builder-allowlisted. On top of it, the dashboard's Integrations surfaces answer
  the question nothing could before: every connection now shows a recent-runs
  strip — one tick per sweep pass, green/amber/red — and "Last sweep …", in the
  connection detail (folded into the existing activity fan-out, no extra round
  trip) and on every account-list row (one bulk windowed read for the whole
  tenant, never a call per connection). A sweep that found nothing to do, and a
  connection that is bound but has no sweeper polling it, are now visible facts
  rather than absences.

### Patch Changes

- 6b3e466: Two follow-ups on the version stamp (#1242). The `SUBSTRAT_` binding namespace
  is now refused at push by name, whatever type it claims — a vertical that could
  declare `SUBSTRAT_VERSION_ID` itself would collide with the injected binding or
  forge the stamp; the unforgeability the kernel-stamped envelope fields get for
  free, a binding channel has to be given at the sandbox contract. And
  `readHistory` surfaces the outbox `version` column on `historyEntry`
  (`version: string | null`) — from the column only, never the envelope, which
  stays deliberately version-free — so joining an event to the push that produced
  it goes through the sanctioned read helper instead of a hand-rolled SELECT.
- Updated dependencies [0cd3055]
- Updated dependencies [4b159da]
- Updated dependencies [d1a5a58]
- Updated dependencies [8912fb8]
- Updated dependencies [6b3e466]
  - @substrat-run/contracts@0.100.0
  - @substrat-run/kernel@0.100.0

## 0.99.0

### Minor Changes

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

### Patch Changes

- 07203fb: Two production defects in the MCP surface, both found by probing the live endpoint rather than by any test, and both invisible to a test suite by construction.

  **A 401 carried no `WWW-Authenticate`.** The challenge was attached to a prepared response and thrown as an `HTTPException`, relying on `problemResponse` handing it back untouched. In a workspace that works; in a pushed BUNDLE it did not, because `err instanceof HTTPException` compares against whichever copy of `hono/http-exception` the bundler gave each package — two copies, and the check is false for a genuine exception. The prepared response was discarded and the document rebuilt from an exception carrying no message, which is exactly what production served: a 401 with an empty `detail` and no challenge, so no client could ever start its authorization flow. The handler now returns the response it built instead of routing it through an error path, reads a status structurally rather than by `instanceof`, and normalises a foreign exception before rendering. `problemResponse` recognises an attached response structurally too, so every route that attaches a redirect or a challenge keeps the guarantee its documentation makes.

  The same `instanceof` also decided whether a 401 from an operation travelled on as a transport failure or was swallowed into an in-band tool result — the inverse bug, reporting "who are you" as something an agent should work around.

  **The RFC 9728 document was never served.** It mounts at `/.well-known/oauth-protected-resource/*` because the spec requires the origin root, and a pushed vertical's manifest listed only its own prefixes in `runWorkerFirst` — so Cloudflare's asset layer answered from the edge with `index.html` and the worker was never invoked. A correctly registered route, unreachable, failing one layer below the code where no lint or test can see it. The platform now routes `.well-known` worker-first whatever a vertical declared (`PLATFORM_WORKER_FIRST_PREFIXES`): a `.well-known` URI is a protocol surface, never an app asset. A vertical that mounts nothing there is unaffected — its own catch-all answers the 404 the asset layer would have.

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

- Updated dependencies [d9ab34d]
  - @substrat-run/contracts@0.95.1
  - @substrat-run/kernel@0.95.1

## 0.95.0

### Minor Changes

- 50e2f81: The masked-export generator is exported: `maskDump`, `maskRecords`, `MASKED`,
  `createPseudonymizer` and `kindOf` are now part of the package surface. The property that
  matters most about a pseudonymized dump — that it still imports and still parses when a
  vertical reads it back — needs the generator, an adapter and a vertical in one process,
  and a vertical's own suite is the only place all three meet.

### Patch Changes

- Updated dependencies [f065a84]
- Updated dependencies [7bf77df]
  - @substrat-run/contracts@0.95.0
  - @substrat-run/kernel@0.95.0

## 0.94.0

### Minor Changes

- 04e4d68: A masked scope export is now **pseudonymized** rather than blanked. Every PII cell used
  to become the literal `[masked]`, which made a pulled scope structurally valid and
  factually useless — every screen read `[masked]`, so nobody could drive a preview, a demo
  or a local repro from one. Now a cell whose column name the PII heuristic _recognises_
  gets a deterministic fake value of the right kind: an email at a reserved domain, a name,
  a phone or postal code that keeps its country code and its digit-and-letter layout. The
  same real value reads the same everywhere in one export — its own row, every event
  payload that quoted it, the timeline — so joins and screens line up. A column the
  heuristic does not recognise is untouched, which is why the file is still personal data.

  Free text and national identifiers still read `[masked]`: a hash cannot invent a
  sentence, and a generated personnummer may belong to a real person. This is
  pseudonymization, not anonymization — the pull stays staff-only, audited and
  jurisdiction-gated, and the CLI now says so.

  `maskSalt` on `createControlPlaneApi` keys the generator; absent, each export gets a
  fresh random salt (still stable within one response, uncorrelated across two).

- 35147a9: The model runtime is bound only for a vertical that declares it (#1054). `substrat.usesModels` in package.json travels with the version, like `outbound` and `sendsEmail`, and the control plane binds `env.AI` only when the platform allows it AND the version asked — so the capability appears in a manifest diff a human reads at admit, rather than being granted to every pushed script. `ModelHost.status()` now applies exactly `createModel()`'s rule: only a row declaring a binding transport is credential-free, so a direct row's factory no longer reports a keyless provider as configured.
- 35147a9: Hosted verticals reach Workers AI through a **binding**, not a credential (#1054). A provider row may declare `binding`, meaning it is also reachable through a runtime capability rather than over HTTP with a token; `createModelHost({ aiBinding: env.AI })` supplies it, and the control plane binds `env.AI` on every pushed script. The `cloudflare` row is then runnable with no `CLOUDFLARE_AI_*` set anywhere — nothing on the script to read, leak or rotate, and Workers AI bills the account that owns it. The HTTP transport is unchanged for hosts that have a token (the local builder studio). Also replaces the default model: `@cf/meta/llama-3.1-8b-instruct` was deprecated on 2026-05-30 and fails at runtime; the default is now `@cf/meta/llama-3.1-8b-instruct-fast`.

### Patch Changes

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

- Updated dependencies [692cb92]
- Updated dependencies [c9f3bac]
- Updated dependencies [e6dbb7b]
- Updated dependencies [568ba88]
- Updated dependencies [1fc01d3]
- Updated dependencies [733469b]
- Updated dependencies [35147a9]
  - @substrat-run/contracts@0.94.0
  - @substrat-run/kernel@0.94.0
  - @substrat-run/psl@0.2.4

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

- 4f10c5a: `ControlPlaneClient` sends one credential per request: with a `serviceToken` it presents only `x-service-token` (the control plane resolves the subject from the token and never consulted the actor header there); without one it presents the dev-only `x-platform-actor` header as before. The console's `?actor=`/localStorage dev-actor override is now a dev-build-only affordance, tree-shaken out of production bundles.
- Updated dependencies [b38cf04]
  - @substrat-run/psl@0.2.3
  - @substrat-run/contracts@0.92.1
  - @substrat-run/kernel@0.92.1

## 0.92.0

### Patch Changes

- Updated dependencies [7843c4f]
  - @substrat-run/contracts@0.92.0
  - @substrat-run/kernel@0.92.0

## 0.91.1

### Patch Changes

- @substrat-run/contracts@0.91.1
- @substrat-run/kernel@0.91.1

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

### Patch Changes

- 7cce6cd: auth-server: migrate to `@better-auth/oauth-provider`, and bump the fleet to Better Auth 1.7

  Better Auth 1.7 **removes** the in-core `oidcProvider` plugin (deprecated since 1.6). Our range
  was already `^1.6.23`, which permits 1.7 — so this was not a migration we could schedule, only
  one we could be surprised by: any dependency refresh would have taken the plugin away and left
  `demos/auth-server` unable to compile.

  The fleet bump is free. Only `admin`, `jwt` and `oidcProvider` are used anywhere in the
  workspace, and only auth-server uses the last two; vertical-auth, control-plane-api, rally,
  handlebar and shop are on email/password + `admin`, and pass unchanged on 1.7.1 (147 tests).

  **The schema is now generated, because hand-keeping it stopped being plausible.** Three tables
  became seven, with forty-odd columns. `db/ddl.generated.ts` and `src/auth-schema.generated.ts`
  are emitted by `scripts/gen-schema.mts` from `getAuthTables(auth.options)` — read off the real
  `buildAuth` config, not a parallel one — and `test/schema-generated.test.ts` re-emits, compares,
  and then **executes the DDL against a real database** and drives the adapter through it. That
  last part is not ceremony: 1.7 adds a required `issuer` column to `account`, a table that
  already existed, and a diff of hand-written DDL would not have flagged it while every password
  sign-in on an upgraded install would have failed.

  **Upgrading an existing store is not `IF NOT EXISTS`.** `db/upgrade.ts` runs before the DDL on
  every boot and handles the two places that construct is silently wrong: `account.issuer` is
  added and backfilled with `local:<provider_id>` (user credentials — carried, never dropped),
  and `oauth_access_token` / `oauth_consent`, whose NAMES 1.7 reuses with different columns, are
  renamed to `legacy_*` so the new DDL creates the new shape instead of leaving the old one in
  place for the plugin to query columns off. Renamed rather than dropped: a clean break is about
  not carrying the old registry forward, not about an unattended `DROP` on a live issuer. Per the
  decision on this change, **relying parties must be re-registered** after an upgrade; what was
  there stays readable under `legacy_oauth_application`.

  **What changed on the wire** — each of these would strand a relying party silently, so each is
  pinned in `test/oidc-flow.test.ts`:

  - **PKCE is mandatory**, confidential clients included. No `code_challenge` ⇒ `invalid_request`
    at the callback. Every RP pointed at this issuer needs it.
  - **The pending authorize request is no longer server-side state.** It travels as the entire
    signed query on the redirect to `/login` / `/signup` / `/consent`, and the page hands it back
    as `oauth_query`. A sign-in that omits it succeeds and resumes _nothing_ — #898's symptom
    through a new mechanism, so the suite asserts the omission fails as well as the inclusion
    working.
  - **Consent** takes `{ accept, oauth_query }` and answers Better Auth's redirect envelope
    (`{ redirect, url }`), not `consent_code` / `redirectURI`. The signed query is also what
    makes tampering detectable, since the request now travels through the browser.
  - **`client_secret_basic` is the default** auth method; the plugin refuses a body-posted secret
    from such a client. Carried-over integrations must register
    `token_endpoint_auth_method: 'client_secret_post'` or move the secret to the header.
  - **Discovery moved to the root** — the plugin serves `/.well-known/openid-configuration`
    itself, so `routes.ts`'s alias onto `/api/auth/…` is deleted rather than kept.
  - **The issuer identity is pinned to the clean origin** via `jwt({ jwt: { issuer } })`. Left
    alone, `oauthProvider` derives it from `baseURL`, which includes `/api/auth`, while every RP
    is configured with `OIDC_ISSUER = {origin}` and fetches discovery from the root. OIDC requires
    those to match; strict clients reject the id_token otherwise. Callbacks now also carry `iss`
    (RFC 9207).

  **The client registry yesterday's work hand-wrote is deleted, and what replaced it is split.**
  `src/clients.ts` (id minting, secret rotation, comma-joined redirect URIs) is gone: the plugin
  ships create/rotate, and `clientPrivileges` in `src/auth.ts` admits only the `admin` role —
  while leaving unauthenticated RFC 7591 registration open, because it consults the hook only
  when a session is present. What stayed ours is what the plugin models differently: it treats a
  client as something a USER owns (`client.userId === session.user.id` on every mutating
  endpoint, and no `disabled` field at all), so listing, editing, disabling and removing are
  ours, or an operator could never withdraw an application someone else registered. Registering
  proxies the plugin's `SERVER_ONLY` admin endpoint — that variant can set `skip_consent`, which
  is a column now instead of a `trustedClients` entry in source, which is why the dashboard can
  offer it.

  **The demo relying party no longer ships a password.** `trustedClients` is gone as an option,
  and secrets are hashed at rest, so `substrat-demo-rp` / `demo-rp-secret-not-for-production` —
  resolved by every deployment, production included — is replaced by a per-boot registration
  whose minted credentials the dev server prints.

  Driven in a browser end to end, not only in vitest: registering a client through the dashboard,
  its secret shown once, then an authorize request landing a signed-out visitor on `/login`,
  signing in there, resuming to `/consent`, approving, and arriving at the relying party's
  callback with `code`, `state` and `iss`.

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

### Minor Changes

- 257e033: A version's declared outbound surface can be checked against what it actually reached (#859, D-46).

  D-46 declares a per-version outbound allowlist and enforces it at the dispatch egress seam.
  What it never did was say whether the declaration is **true**. Two blind spots: a pre-#303
  version resolves `hosts: null` and passes through unenforced, and DO-originated egress is not
  intercepted at all — so a `fetch` made inside a scope DO was neither enforced nor recorded.

  `GET /verticals/:slug/egress` closes the reporting half. It reads the `fetch` spans the
  platform now emits (#858 proved they reach dispatch-namespace verticals, and that a
  DO-originated fetch carries a resolvable `url.full`/`server.address`), aggregates them to
  (service, host, origin), and joins each against the declared `outbound` of the version that
  deployment ref belongs to. `matchesOutboundHost` does the comparison — the same function the
  egress worker enforces with, so "allowed" cannot mean one thing here and another at the seam.

  The console renders the difference **in the Outbound column of the versions table**, beside the
  Admit button, because the admit decision is about the difference and a reader comparing two
  columns by eye is how drift gets missed. An undeclared host shows its origin, and
  `from a durable object — not enforced` is the whole point: that call was never refused because
  nothing could see it.

  **Three distinctions this refuses to collapse**, each of which would turn the report into a lie:

  - **`unenforced` is not `undeclared`.** A pre-#303 version declares nothing and the egress
    worker lets it through by design. Rendering its hosts as violations would blame a vertical
    for the platform's own documented tail.
  - **`unused` is not a fault.** A declared host not seen in the window is dimmed, never flagged —
    a quiet window is evidence of nothing.
  - **`samplingRate: null` is not `1`.** One says every call was seen; the other says coverage is
    unknown. The coverage line under the table states the window, the sampling, and any
    truncation on every render rather than only when something looks wrong — an egress report
    that silently drops hosts is worse than none.

  `observedEgress` is **optional** on `ObservabilityReader`: a backend can serve metrics and logs
  and still have no span data, and absent must 501 rather than return an empty report, which would
  read as "this vertical reached nothing".

  **The dataset trap, recorded because it fails silently.** Spans are in `otel`, not
  `cloudflare-workers`. Passing the wrong dataset returns an empty result with `success: true` —
  never an error — so a wrong name is indistinguishable from a vertical that called nothing. A
  `view: 'traces'` query with `datasets: ['cloudflare-workers']` returned 0 traces after reading
  41M rows over seven days while 38 sat there. `querySpans` therefore omits `datasets` entirely,
  which is the form actually verified on TEST, and filters on `spanName = 'fetch'` — never
  `durable_object_subrequest`, which fires for the worker→DO hop and DO→DO stub calls, carries no
  url or server, and so proves nothing about egress.

  Enforcement is unchanged and still worker-context only: this reports, it does not refuse. Whether
  we also want to _stop_ DO-originated egress is #861, and is deliberately a separate decision.

### Patch Changes

- @substrat-run/contracts@0.86.0
- @substrat-run/kernel@0.86.0

## 0.85.0

### Minor Changes

- 812c323: Pushed verticals can declare Workers automatic tracing, off unless the platform sets a rate (#858).

  Every `substrat push` has uploaded its script with `observability: { enabled: true }`, and that
  has been buying **logs only**. Cloudflare is explicit: _"While automatic tracing is in early beta,
  this setting will not enable tracing by default, and will only enable logs."_ Spans need their own
  `traces` block, which nothing sent.

  `WfpUploaderOptions.traceSampling` adds it. Absent — every caller today — omits the block entirely,
  so deploying this changes nothing about what any script emits. The control plane reads it from
  `VERTICAL_TRACE_SAMPLING`, and only the **test** environment sets one (`"1"`); prod sets nothing.

  **A rate, not a boolean.** Tracing instruments every I/O operation, each span is one observability
  event sharing quota with Workers Logs, and beta pricing ends 2026-10-01 — so the fleet question was
  never on-or-off but how-much, and a dial lets TEST run at 1 while prod stays dark. `undefined` and
  `0` are deliberately different: undefined never declared tracing, `0` declared it and samples none.
  An unparseable or out-of-range value is ignored rather than clamped, because #858 concludes from an
  _absence_ of spans and a silently-clamped typo would make that absence unfalsifiable.

  **What this is for.** D-46 documents that Cloudflare outbound workers do not intercept
  Durable-Object-originated subrequests, and verticals are DO-centric — so that egress is beyond the
  egress worker. Automatic tracing is instrumented inside workerd and emits a `durable_object_subrequest`
  span, which would make those calls visible even though they stay unenforceable. Whether any of it
  reaches a **dispatch-namespace user worker**, and whose account the spans land in, is undocumented
  either way; that is the question TEST is being asked, not an assumption this change bakes in.

### Patch Changes

- @substrat-run/contracts@0.85.0
- @substrat-run/kernel@0.85.0

## 0.84.0

### Minor Changes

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

- 7c58211: An auto-admitted version says so, and the vouch that lists it has a button.

  Listing a vertical is the moment other tenants start trusting its code, so
  `setVerticalListed` refuses while prod points at a version carrying only the
  auto-admission note — no human has read it. The refusal is correct. Everything around
  it hid what it wanted:

  - `mapError` had no pattern for the message, so the refusal fell through to the generic 500. The console's List button answered `internal error` — the #828 shape again, a
    throw naming its own fix collapsed into a body that names nothing. It is a 409 now,
    with its text, matched on the same string the contract suite already pins against both
    adapters.
  - The console rendered the bare `admission` field, so an auto-admitted version showed a
    green **Admitted** badge. It reads **Auto-admitted · needs a vouch to list** now —
    `effectiveAdmission`, the same disagree-with-the-directory discipline as
    `effectiveStatus`.
  - The versions table only rendered its action cell for `pending`, so the staff admit that
    clears the note — the one act that makes a private vertical listable — had no button
    anywhere in the console. A **Vouch** button now appears on exactly the versions where
    `admitVersion` would change something.

  Found on `substrat-9yjbbn/auth-server`, which was admitted, promoted, serving, and
  unlistable, with no way to learn why or to fix it without a raw REST call.

- Updated dependencies [716a9df]
- Updated dependencies [5b7fbc0]
- Updated dependencies [892d611]
- Updated dependencies [946dd47]
  - @substrat-run/contracts@0.84.0
  - @substrat-run/kernel@0.84.0

## 0.83.0

### Minor Changes

- 15df906: Updating a permission on an existing connection no longer means re-typing a working credential.

  The entry above this one closed three quarters of #726 and said plainly that this quarter was
  not built. This is that quarter.

  A connection's grants could only ever be written **alongside a credential**. Both writing doors —
  the dashboard's connect flow and the tenant relay — write the secret and then loop `grants`, so
  the remedy for "a capability is missing" was "re-submit your Scrive credential", on a rotation
  path that, done wrong, replaces a working one. And the #592 reconcile did not help, though it
  looked like it should: it gathers grants that **already exist** as directory rows and delivers
  them to scopes. It repairs a dropped _delivery_; it never creates a grant that was never made.

  So `protocol:attach` sat missing on a live connection for months (#716) with no proportionate way
  to add it — and once the read-back landed, the situation was that an operator could finally _see_
  the problem and still had only the disproportionate repair.

  ## Heal first, gather second

  `reconcileConnectionGrants` runs before the gather on both the reconcile route and
  provision-instance, so no path can forget it. A key the connector declares and the connection
  does not hold is granted **tenant-wide** — materialized per scope by the existing #592 machinery,
  so it reaches installs that do not exist yet — and the lever that applies it is the one operators
  already reach for, the idempotent re-provision. A connector that declares a new grant delivers it
  on the next reconcile.

  Best-effort by contract: healing reaches the directory, and a failure there must never take down
  the reconcile it rides on. A bad pass leaves exactly the behaviour that shipped before it existed.

  ## Why this is not the button that was declined

  The distinction is the whole reason this one is legitimate, so it is worth stating rather than
  assuming.

  A grant-only write route would let a person add an arbitrary permission to a connection from a
  console: an authority decision, taken by someone, with no tenant principal behind it — precisely
  the laundering `connections.md` §3.5.1 forbids.

  This decides nothing. It materializes a requirement the **connector declared in code**, exactly
  as a module's declared schedules are projected as `system:<moduleId>` grants at provisioning. No
  one chose it, so there is no act to attribute, and the platform actor on `grantedBy` is honest
  rather than a stand-in for a person. What a connection may do still follows from a declaration
  that lands in a diff — it simply no longer needs a credential to deliver.

  ## A floor, never a ceiling

  Declared keys are granted; nothing is ever revoked. A connection may legitimately hold more than
  its connector declares — a second connector on the same provider, a key granted for a path not
  modelled here — and a reconcile that pruned to the declaration would revoke authority nobody
  asked it to touch, on every tenant at once the day a declaration shrinks. `lint:connector-grants`
  checks that same floor against the dashboard's catalog, so the two cannot drift apart in the
  direction that matters.

  The trade that buys, stated rather than hidden: a key that stops being declared is not cleaned
  up. `protocol:read` — needed by nothing since the per-dispatch capability — stays on connections
  already granted it. Harmless, visible in the read-back, and deliberate.

  ## Verified against a real host, not a mock directory

  The load-bearing assertion is that the healed grant is **enforced**, so it is made through the
  scope's own read-back rather than the directory's list: a row nobody delivers is the #592 failure
  mode in reverse, and asserting on the list would have passed for it. Around that: the grant
  reaches a later install, a second pass changes nothing, a key the declaration does not name
  survives, a working scope-targeted grant is not shadowed by a tenant-wide twin, nothing outside
  the declaration's (tenant, vertical, provider) is touched, and a host that declares no connectors
  behaves exactly as before. The route-level test drives the whole path and checks the credential
  comes out untouched.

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

### Patch Changes

- Updated dependencies [9cfb99d]
  - @substrat-run/contracts@0.81.0
  - @substrat-run/kernel@0.81.0

## 0.80.0

### Minor Changes

- 4dc28f4: Declaring a per-tenant store now gives it to the tenants that already exist (#825).

  `runtimeNeeds.tenantStores` (D1) and `runtimeNeeds.blobStores` (R2) were minted only in the
  tenant-creation lifecycle — a gate every installed tenant passed long before the declaration
  was written, and never passes again. So declaring a store in version N+1 gave it to _nobody_:
  not at promote, not at version-binding, not at `substrat scope provision`. Adoption was an ops
  step someone had to remember, per tenant, for a need the code had already started depending on.
  It was found the way that always ends: contract signing in a live CRM renders the avtal PDF and
  uploads it _before_ the operation that freezes it, so `host.attachments()` refusing meant no
  contract could be sent for signature at all — fail-closed, correct, and unfixable from the
  vertical.

  **Promote reconciles the fleet.** After the in-place serve (and only after — until then the
  serving pointer still names the old version, so the declaration read would be the previous one),
  a promote diffs each declared need against the ledgers for every tenant holding a servable
  install, mints what is missing, and attaches the bindings in one ledger-derived PATCH rather
  than one per tenant. Both ledgers are read once and diffed in memory, so the common case —
  nothing newly declared — costs two reads and mints nothing, and re-promoting is silent.
  Declaring a store is now push-and-it-works.

  It is deliberately not part of the serve's success: a minting failure must not fail a promote
  whose code is already live and serving. It lands an ops-failure row, rides back in the promote
  response (`substrat promote` prints each mint, and warns loudly on a failure), and leaves the
  per-scope retry in place.

  **`substrat scope provision` is that retry.** It now mints and binds what the serving version
  declares before reconciling, and carries a freshly minted `tenantStores` handle into the
  reconcile so the vertical migrates it inside the usual K-31 ready-gate — a bound but unmigrated
  database fails as loudly as an absent one.

  **And the gap is visible while it lasts.** The real defect was never the missing mint but the
  silence: `/scopes/:id/health` reported green on a scope whose next upload was guaranteed to
  throw. It now compares DECLARED (the serving version's manifest) against MINTED (the ledger) and
  returns `missingStores`, which the console's scope detail and `substrat scope status` render
  with the lever that fixes it.

### Patch Changes

- Updated dependencies [83b0ca3]
  - @substrat-run/contracts@0.80.0
  - @substrat-run/kernel@0.80.0

## 0.79.0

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
- Updated dependencies [87ec6f2]
  - @substrat-run/contracts@0.79.0
  - @substrat-run/kernel@0.79.0
  - @substrat-run/psl@0.2.2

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
- Updated dependencies [6ac51d1]
  - @substrat-run/contracts@0.64.0
  - @substrat-run/kernel@0.64.0
  - @substrat-run/psl@0.2.1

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

### Patch Changes

- Updated dependencies [39807d7]
  - @substrat-run/contracts@0.62.0
  - @substrat-run/kernel@0.62.0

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

### Patch Changes

- Updated dependencies [ee491fc]
  - @substrat-run/contracts@0.61.0
  - @substrat-run/kernel@0.61.0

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

### Patch Changes

- Updated dependencies [92e9e03]
- Updated dependencies [3ee5903]
  - @substrat-run/contracts@0.60.0
  - @substrat-run/kernel@0.60.0

## 0.59.0

### Minor Changes

- eda5d01: feat: the dashboard Integrations page becomes real — tenant-scoped connection routes on the control plane, a Scrive connect flow in the app's Settings, and manifest `requires:` driving the "enabled but missing its settings" state

  The control plane grows a tenant-scoped connection surface (`GET/POST /tenants/:t/connections`,
  `DELETE /tenants/:t/connections/:id`) — the POST reuses the §3.5.2 relay's upsert semantics
  (create, or rotate the one live row in place so its grant tuples survive), behind platform-actor
  auth. This is the door the dashboard needed: its own directory holds its GitHub connections, but
  a provider credential a platform-run connector consumes (Scrive) must land in the shared plane's
  store — the one `connector:<provider>` dispatch actually opens.

  The dashboard's Settings → Integrations tab and the account-level Integrations page drop their
  demo fixtures: a vertical declares a provider in its manifest `requires:` (Meridian now declares
  `scrive`), the tab renders it connect-or-"required, not connected", and the connect dialog
  collects the provider's server-declared credential fields (Scrive's OAuth1 four-part), write-only.
  Authorization is the in-scope `dashboard/begin-connection` act (`dashboard:manage-integrations`);
  the credential rides one call to the store that seals it. A declared-but-unconnected provider
  never gates the app — a dispatch with no live connection settles pending and delivers once
  connected. Scrive connections are granted `protocol:record-signature` + `protocol:attach`, so
  both the signature write-back and the sealed-PDF landing work.

### Patch Changes

- 1fab6f7: fix: serve-in-place recovers missing asset bytes from the archive script — promoting an asset-carrying version works (closes #578)

  The byteless re-serve at promote bet on the runtime's asset store being deduped
  namespace-wide; it dedupes PER SCRIPT, so the stable serving script's upload
  session reported every hash missing that the push had just uploaded to the
  version's archive script — and every promote of an asset-carrying version 502'd
  at the "no bytes" guard, with a remedy (re-push) that could never reach the
  stable script's store. A vertical that adopted #340 native assets could never
  promote again.

  The fix is #578's option 1, symmetric with #286 module recovery: the archive
  script is the bundle store for assets exactly as for modules.

  - `uploadAssets` (wfp.ts) takes an optional `recoverContent` hook: when a bucket
    wants a hash the upload carries no bytes for, the bytes are fetched back on
    demand and verified against the manifest's content-address before uploading
    under it (D-44: what is trusted is the bytes; what is verified is the key) —
    the fetch is only paid when per-script dedupe actually misses.
  - `createControlPlaneApi` gains the host-injected `fetchVerticalAsset` seam (the
    asset twin of `fetchVerticalModules`); `serveVersionInPlace` binds it to the
    promoted version's archive ref.
  - The control-plane worker implements the seam over the `DISPATCH` binding —
    assets are served by the runtime's edge without invoking the worker, so a
    plain dispatch fetch of the path returns the bytes (redirects from
    `html_handling` followed by hand, against the same script).
  - The "no bytes" refusal now says what recovery attempted and keeps the re-push
    remedy only because it is now real: a fresh push mints a fresh archive script
    the next promote recovers from.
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

- 526dc1a: fix(control-plane-api): reap and fork-delete strand storage on a script that never implemented delete-scope, instead of pinning the row forever

  A scope bound to a script that answers 501 for `POST /internal/delete-scope`
  (the standalone-app shape — the retired auth-server lineage is the canonical
  case) could never be reaped: the vertical hop aborted every attempt, the scope
  sat `archived` forever, and the lineage's delete stayed refused. Those bytes
  are unreachable through every platform verb — export and delete alike — so
  once the backup contract has resolved (a copy landed, or `backup: false` was
  the explicit consent), the reap now strands them on the script (they die with
  it at orphan cleanup, #248 — the same stranded-not-deleted posture as rebind's
  `abandonData`) and tombstones the directory row, reporting
  `storageStranded: true`. A real failure from an implemented wipe (5xx, timeout)
  still aborts — 501 is the only shrug.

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

- b8bdb9d: fix(control-plane-api): drained provisioning targets the serving script, and a stuck intent gives up honestly (#570)

  The acme provision-tenant intent retried every sweep for six days (577 attempts)
  because the handler's two halves aimed at two different scripts: the tenant-store
  D1 binding was patched onto the vertical's stable SERVING script, while the
  provision call dispatched through the scope's pinned version to the per-version
  script — which has no store bindings, so the vertical refused "no tenant store
  attached" forever. A still-provisioning scope that lacks its serving pointer while
  its vertical serves in place is now stamped onto the serving script (serving ref +
  version pointer) before the client resolves, on both the provision-tenant and
  provision-sibling paths — safe exactly because such a scope has never activated,
  so there is no data to hop. The stranded acme scope converges on its next drain
  pass with no manual adopt-serving.

  And a structurally-stuck intent no longer pretends to be transient forever: at
  `MAX_PLATFORM_REQUEST_ATTEMPTS` (100 passes ≈ a day at sweep cadence) the drain
  settles it `failed` carrying its last real error — what the proposer's read
  actually surfaces — and lands a durable ops-failure row (#559) for the operator,
  instead of burning an attempt every 15 minutes visible only to someone reading
  `_substrat_platform_requests` by hand.

- Updated dependencies [4eb90ca]
- Updated dependencies [c1faa15]
  - @substrat-run/contracts@0.56.0
  - @substrat-run/kernel@0.56.0

## 0.55.0

### Minor Changes

- 8cd5039: feat(dashboard,control-plane-api): builders see their own vertical's failure history (#559)

  `GET /ops-failures` opens to builders, tenant-narrowed by the forced-filter
  pattern (`GET /scopes` precedent): a builder reads only its own tenant's rows,
  platform-level rows (null tenant) stay staff-only, and staff keep the fleet
  view. The dashboard grows the pipe — a tenant-pinned `listOpsFailures` on the
  authority seam, `GET /api/deployments/:slug/failures` (owned-slug-checked, with
  an embedded-host fallback) — and a "Recent failures" panel on the vertical
  detail: when, operation · stage, status, message, and the upstream
  `reference = <id>` with a copy affordance. A red CI run is now explainable from
  the dashboard without staff involvement; a `reference` row says "platform
  fault, here is the Cloudflare support handle", not "your code broke".

### Patch Changes

- 512822b: fix(control-plane-api): the platform's own export→restore calls ride out a transient blip (#559)

  When the control plane talks to a vertical deployment on the caller's behalf —
  the preview fork's restore, the snapshot copy, a backup restore, adopt/rebind
  onto the serving script — a one-shot downstream 5xx (a DO storage blip) now
  heals on the same bounded backoff the install path already uses, instead of
  failing the request. Cheap at exactly these call sites: the dump is already in
  memory and the far end is drop-then-replay idempotent — unlike CI's blind
  retry, which burns a freshly pushed version per attempt. Honest refusals (4xx,
  and 501 = not implemented) still surface immediately, and a persistent fault
  still exhausts, answers honestly, and lands its ops-failure row.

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

### Minor Changes

- 9f28da1: feat(console): links into Cloudflare — find the right DO, database and bucket

  The console rendered every identifier an operator needs and never said where any of them
  resolves, so "which Durable Object is this scope?" ended in the dashboard's search box. Two
  reads close that:

  - `GET /platform/runtime` — the account and dispatch namespace the refs resolve in, injected
    by the host (`platformRuntime`) exactly like the observability reader. It carries **no
    credential**: it is the account the deployment already advertises in every dispatch URL.
    Unconfigured answers `null`, not 501 — a self-host control plane is a normal deployment,
    and the console degrades to plain identifiers rather than an error.
  - `GET /tenants/:t/stores` — the #301 and #473 ledgers as inventory. `listTenantStores` was
    documented as the console's read from the start and no route exposed it; on Cloudflare the
    `ref` IS the D1 database id and the R2 bucket name, so it is directly addressable.
  - `GET /platform/do-namespaces?script=…` — a scope's Durable Object namespace, by the id the
    dashboard addresses it with. Nothing in the platform record carries that id, so it is
    resolved through a host-injected reader (`createCfDoNamespaceReader`, TTL-cached, bounded
    page walk) and narrowed to the asked-for script server-side — an account-wide listing has
    no business crossing to a browser. 501 when unconfigured, because "I cannot look" and "that
    script defines none" are different answers.

  All staff-only (absent from `BUILDER_ROUTES`, so a builder 403s), read-only, and additive.

  Console side: tenant detail gains a **Stores** card and scope detail a **Cloudflare** card
  (serving script, Durable Object, the tenant stores for that scope's vertical). Link
  construction is one module with one rule — a link is built only from coordinates we actually
  hold, and anything missing renders as the plain id rather than a URL that lands somewhere
  arbitrary. The URL shapes are pinned in one table, verified against the dashboard, and
  covered by a test, so a Cloudflare reshuffle is a one-line fix.

  A Durable Object shows its NAME (the scope id verbatim — `SCOPE.idFromName(scopeId)`, the
  only handle a human can carry, since the hex object id is a hash) and links to the _namespace_
  it lives in, falling back to the namespace list when the lookup is unavailable. There is still
  no per-object page in the dashboard; this is as close as the provider allows.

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

- 0061325: chore(deps): one better-sqlite3, and it is 13.0.3

  The workspace had drifted onto three copies — `^13.0.3` in adapter-sqlite, `^13.0.2` in
  manyfold, `^12.0.0` in ten other packages — which is how `pnpm install` started failing.

  v13 changed its packaging: it **dropped its install script** and now ships prebuilt binaries
  for all eight platform targets inside the tarball, declaring `"gypfile": false`. It still
  ships a `binding.gyp`, and pnpm applies npm's legacy rule — _binding.gyp present + no install
  script ⇒ `node-gyp rebuild`_ — ignoring that opt-out. With `better-sqlite3` on the
  `onlyBuiltDependencies` allowlist, pnpm ran that phantom build and died wherever `node-gyp`
  isn't installed. CI images ship one, which is why it only bit locally.

  So the allowlist entry is now the bug rather than the fix: nothing in the tree needs
  compiling. Dropping `better-sqlite3` from `onlyBuiltDependencies` is the whole repair — the
  prebuilt binary is already on disk and `lib/binding.js` finds it.

  Two things had to move for that to be true everywhere:

  - **`overrides: { "better-sqlite3": "13.0.3" }`** — better-auth declares a `^12.0.0` peer, so
    pnpm was quietly resolving a _second_, duplicate v12 copy alongside ours. That copy needs a
    real build, and once better-sqlite3 left the allowlist it would have arrived with no binary
    at all on a fresh clone. The override collapses the tree to one version; a matching
    `peerDependencyRules.allowedVersions` records that v13 is deliberate, not unnoticed. All six
    better-auth packages pass on it.
  - **`create-substrat`** no longer scaffolds `onlyBuiltDependencies: ['better-sqlite3']`, which
    would have handed every new project the same failure.

  `@types/better-sqlite3` goes `^7.6.x` → `^9.6.0` to match. Requires Node >= 22, which CI
  (22 and 24) already satisfies.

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

### Patch Changes

- Updated dependencies [fa85dd8]
- Updated dependencies [5063d1c]
- Updated dependencies [d7d8fa9]
  - @substrat-run/contracts@0.50.0
  - @substrat-run/kernel@0.50.0

## 0.49.0

### Minor Changes

- 00ff102: feat(observability): one merged log stream across a vertical's versions

  The log read seam narrows to a **set** of services (`services: string[]`) instead of one:
  a builder's unit of interest is a vertical, which serves from several deployed units at
  once (the stable serving script plus per-version archives). `GET /observability/logs`
  accepts a repeated `service` param (capped at 20 — one backend query each) and answers the
  services' events merged newest-first, capped at `limit` overall. A single `service` param
  behaves exactly as before, and no `service` at all is still the fleet view.

  Consumer-side: the dashboard's per-app Observability tab now shows logs under "All
  versions" — every version that served, merged, with a version chip per line — where it
  previously showed nothing until one version was picked. Unowned refs are still dropped by
  the tenant narrowing before the plane is asked, so a mixed set is a request, never a claim.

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

### Patch Changes

- 5ad59c5: fix(previews): mint clean-room preview hostnames under the jurisdiction base

  A clean-room (empty, source-less) preview — the shape behind a long-lived test
  environment — derived its `--<tag>` URL from `platformBaseDomains[0]`, which in
  production is the bare apex `substrat.run`. The wildcard DNS/cert lives on
  `*.global.substrat.run`, so the minted hostname
  (`crm-eff-<tenant>--test.substrat.run`) resolved to NXDOMAIN and the environment was
  unreachable. Mint under `<label>.<jurisdiction>.<baseDomain>` instead — exactly as
  provisioning does — so the URL lands on the wildcard. The regression was masked by a
  test configured with a single, already-jurisdiction-qualified base; the test now uses
  the production shape (bare apex first) and asserts the `.global.` segment is present.

- 9c7987b: fix(previews): a retried `preview create` re-forks, instead of adopting the empty leftover

  A preview only holds data once its two-phase create finished: the directory row lands first
  as `provisioning` (K-31), the fork's export→restore runs against the PR version's
  deployment, and `activateScope` is the **last** step. A create that died in the data copy
  therefore leaves a `provisioning` row over an empty DO.

  `orchestratedPreview` matched an existing preview on `(kind, slug)` alone, so the next
  create adopted that row and took the **reuse** branch — which rebinds the version, renews
  the TTL and binds the hostname, but never copies data. The preview came back
  `reused: true`, CI printed `✓ preview '<tag>' updated … against a fork of prod`, and the
  reviewer got a URL onto an empty database. The generated CI workflow retries
  `preview create` on a transient, so this was the _common_ path, not a corner: attempt 1
  forks and dies, attempt 2 adopts its corpse and goes green.

  Reuse now requires `status === 'active'`. A half-built leftover is reaped (DO bytes in its
  own deployment, then the directory row and its `--<tag>` hostname) and the create falls
  through to a fresh fork — which is what the retry was asking for. `refresh: true` takes the
  same path, fixing a second bug on the way: its fresh scope used to collide with the old
  row's still-bound hostname (`hostname '…' is already bound to another scope`).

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

### Patch Changes

- Updated dependencies [6a7b4a8]
- Updated dependencies [a90dec0]
- Updated dependencies [3fcf34b]
  - @substrat-run/kernel@0.47.0
  - @substrat-run/contracts@0.47.0

## 0.46.0

### Minor Changes

- b94f735: feat(observability): richer per-app log detail — carry trigger/eventType/entrypoint/requestId/timing through the neutral seam, plus an expandable raw event

  The observability read seam (`RecentLogEvent`) now carries `trigger`, `eventType`,
  `entrypoint`, `requestId`, and CPU/wall timing alongside `message`/`level`, mapped from the
  Cloudflare backend in neutral vocabulary (no provider field names leak past the seam). The
  dashboard's per-app and per-vertical log panels render these inline — the trigger leads
  (e.g. `default.importDump`), with the message, `eventType · entrypoint`, outcome, CPU time,
  and request id — and a row expands to the full JSON event, the drill-down Cloudflare's own
  console gives.

  The tenant-narrowing wrapper now passes the backend `raw` event through for an **owned**
  service: the ownership gate already proved the service is this tenant's, so the event is its
  own telemetry, and that gate — not a trimmed field set — remains the boundary.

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

### Patch Changes

- @substrat-run/contracts@0.43.0
- @substrat-run/kernel@0.43.0

## 0.42.0

### Patch Changes

- Updated dependencies [b0355b4]
- Updated dependencies [b0355b4]
  - @substrat-run/kernel@0.42.0
  - @substrat-run/contracts@0.42.0

## 0.41.0

### Minor Changes

- e3cd3cd: Hostnames die with their scope. Deleting an app archived its scope but left
  every hostname row behind — the default mint lingered on the Domains page
  (App column showing a raw scope ULID), and the #423 heal pass would flip it
  back to `active` forever. Two-sided fix: the dashboard's `deprovisionApp` now
  unbinds ALL of the scope's hostnames (default mint, per-surface mints, custom
  domains — the CP DELETE releases a custom domain's Cloudflare object), and
  `reconcilePendingHostnames` opens with an orphan pass that unbinds any row —
  whatever its status — whose scope is `archiving`/`archived`/`reaped`, so
  existing orphans clear on the next sweep instead of needing a manual click.
  `HostnameReconcileAdmin` grows `listScopes` + `unbindHostname` (both already
  on `HostAdmin`), and the reconcile result reports `orphaned`.
- 1f51134: Per-app Observability tab (#471): the app detail page gains logs + metrics for
  the app's vertical, per deployed version, with level / message-search filters
  and a 1h/24h/72h window. The `ObservabilityReader` contract grows an optional
  `search` term (neutral substring-on-message capability — each backend maps it
  to its own query language; Cloudflare's reader files it as a telemetry-query
  filter), threaded through the plane's `/observability/logs` route. Isolation is
  unchanged in kind and now tested wider: "filtered by app" narrows the ownership
  map server-side (an unowned slug answers `[]` without the staff-wide query ever
  issuing), and builder log responses are projected to the neutral field set — a
  backend's `raw` payload never passes through the seam.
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

- 653a592: The bound-scope delete refusal reaches the caller. `deleteVertical` refuses
  while any scope is still bound, naming the count and the way out ("still backs
  N scope(s) — delete or rebind them first"), but `mapError` had no pattern for
  the message, so the console showed the generic 500 "internal error" instead —
  exactly the masking the route's own comment claimed could not happen. The
  message now maps to a 409 like the registry's other state conflicts.
- Updated dependencies [d222905]
  - @substrat-run/contracts@0.41.0
  - @substrat-run/kernel@0.41.0

## 0.40.0

### Minor Changes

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

### Patch Changes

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

- 7781cc2: Cross-lineage rebind learns `abandonData` (#389): a directory-only flip for a scope whose
  source script predates the `/internal/export` surface (#236) and so cannot be dumped at
  all. No bytes are carried — the source script's copy stays intact as the backout, and the
  scope is re-provisioned on the target via the idempotent `/verticals/:slug/instances`.
  CLI: `substrat scope rebind --abandon-data`. Also: a vertical answering an `/internal/*`
  call with non-JSON (an old script's SPA fallback) now surfaces as an actionable 502
  instead of an unhandled parse error → opaque 500.
  - @substrat-run/contracts@0.37.1
  - @substrat-run/kernel@0.37.1

## 0.37.0

### Minor Changes

- 705b806: A scope can be rebound onto a DIFFERENT vertical lineage's serving script, data
  carried (#389) — the update-rebind behind retiring a platform-owned lineage in
  favour of a tenant-owned one (`manyfold` → `substrat-9yjbbn/manyfold`). Staff-only
  `POST /tenants/:t/scopes/:s/rebind-vertical` (a builder is 403'd by the allowlist's
  default-deny: a lineage crossing re-homes data under a different registry owner) and
  `substrat scope rebind <scopeId> --to <vertical>`. The same data-first shape as
  adopt-serving — export from the script that holds the data today, restore into the
  target's serving script, only then flip routing and cross the version pointer (which
  rewrites the scope's `vertical` in the same audited act). The one new gate: the two
  lineages' migration histories are independent, so the crossing is refused unless the
  scope's bound version and the target's serving version carry the same migration
  digest — or the operator passes `--ack-migrations` after reading both diffs. The
  source script's copy is never deleted; it is the backout.
- 8869413: The install is now a durable, inspectable operation (#424, the remaining half). The
  dashboard records each stage of an install — directory → provision → activate →
  hostname → identity — as a per-step row in the platform-request shape
  (status/attempts/last_error), written live as the install runs. The Apps view renders
  the step list on a provisioning card (polling while it runs) and, on a failed one, shows
  the step that died with the downstream error VERBATIM; Resume re-enters the same rows,
  bumping attempts, so a healed install reads `provision ✓ (2 attempts) → activate ✓`. A
  `provisioning` row whose directory scope is already `active` is reconciled on read
  (case 4's eternal spinner heals on the next page load). CLI parity: `substrat installs
<slug>` lists a workspace's installs with directory status + served hostname, and
  `substrat scope status <scopeId>` prints one scope's directory truth (status, bound
  version, serving script, role health) — backed by tenant-narrowed builder access to the
  directory read routes (`GET /scopes` forces the caller's tenant; per-scope reads hide a
  foreign tenant as 404).

### Patch Changes

- @substrat-run/contracts@0.37.0
- @substrat-run/kernel@0.37.0

## 0.36.1

### Patch Changes

- 3e939b9: Install failures now say what the vertical said (#424 cases 1+2). A non-JSON refusal
  body — the shape a foreign vertical or a runtime error page answers with — surfaces
  verbatim (truncated at 500 chars) instead of collapsing to "vertical refused
  provisioning: 503 Service Unavailable"; JSON `{error}` bodies pass through bare as
  before. And the install endpoint rides out transient 5xx answers from the vertical on a
  short backoff (the binding-attach → script-settings propagation race) instead of
  surfacing a one-shot failure — honest refusals (4xx, 501) still fail immediately.
  `provisionRetryDelaysMs` overrides the backoff for tests.
  - @substrat-run/contracts@0.36.1
  - @substrat-run/kernel@0.36.1

## 0.36.0

### Minor Changes

- 20343bb: One (bare slug, tenant context) → registry id resolution for every route that addresses
  a vertical (#417). Registry rows for pushed verticals are keyed `<tenantSlug>/<slug>`;
  a builder got the prefix from auth, but a staff/service caller — the CLI over a service
  token, the dashboard's tenant-narrowed seam — queried the bare slug and missed, so
  `substrat versions <slug> --tenant <t>` came back empty and the dashboard refused to
  install a workspace's own just-pushed private vertical.

  The control plane now reads the workspace a staff caller acts for from the same
  `x-substrat-tenant` header a builder session uses (exported as `TENANT_HEADER`), and
  `versions`/`channels`/`history`/`promote`/`publish-request`/`adopt-serving`/previews
  resolve the prefix exactly as a pinned push forms it — existence-guarded, so a pin never
  redirects to a lineage that is not there: a bare slug the workspace owns and a
  platform-owned bare slug stay addressable as themselves, and an unknown pin is a no-op.
  Config delivery's `verticalForScope` retries the prefixed id on its miss path too, so a
  scope bound to a bare spelling of a prefixed lineage still resolves.

  The CLI sends the tenant header with every auth kind (it was browser-session-only): a
  service token keeps its staff reach, and `--tenant` / `SUBSTRAT_TENANT` / the stored
  default now name the workspace for slug resolution.

### Patch Changes

- c8c0624: A dispatch/transport rejection on the vertical's `/internal/*` surface (a cold-starting
  script, a DO reset, a missing dispatch entry) now surfaces as a `ControlPlaneError` 502
  naming the verb and the runtime's own message — "vertical unreachable during configure:
  …" — instead of propagating raw and collapsing to the API boundary's generic 500
  "internal error" (#391). A non-ok response is unchanged: still the vertical's own
  status and message. Callers can treat the 502 as the transient it usually is; the
  dashboard's install step 3 now retries exactly this window.
  - @substrat-run/contracts@0.36.0
  - @substrat-run/kernel@0.36.0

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

### Patch Changes

- c200778: Custom-hostname failures now say what actually broke, and heal themselves. A 401/403
  from Cloudflare's custom-hostname API is a platform misconfiguration (the API token
  missing 'SSL and Certificates: Edit' on the SaaS zone), not the tenant's DNS — the
  provisioner's error now names the token so the note stored on the binding sends the
  operator to the right place instead of the tenant to their DNS provider. The reconcile
  sweep additionally retries `failed` rows that have no Cloudflare hostname id — a create
  that never landed (bad credential, transient error) now self-heals on the next pass
  once the cause is fixed, while `failed` rows _with_ an id (a real validation verdict)
  stay terminal for the sweep. Dashboard side (unpublished): the per-app Domains tab now
  renders the failure note, the DNS records to publish, and a per-row "Check again",
  and the add flows surface an immediately-failed issuance instead of a bare pill.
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

- 0b9220e: Refuse the silent lineage fork (#388). A first push of a registry id that doesn't exist yet, whose product name matches an existing lineage the push could confuse itself with (platform-owned, marketplace-listed, or the acting workspace's own), is now refused with the fix named — package.json `substrat.slug`/`substrat.tenant` decide where a push lands — instead of quietly creating a second same-named vertical whose pushes the existing installs never see. `substrat push --allow-fork` makes a deliberate second lineage explicit. Same-name-under-another-tenant stays allowed (each tenant's namespace is its own), and a builder is never told about a foreign private slug. The CLI also prints a pin-it hint while the slug is derived from the package name (a rename would fork the lineage, #399), and surfaces the control plane's refusal text directly instead of raw JSON.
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

### Patch Changes

- c0b3464: Make the lineage fork behind a silent config-delivery 501 self-diagnosing

  A `substrat push` publishes versions under the slug it derives from the project
  (`package.json` `name`, unless `substrat.slug` pins it), while installs/hostnames — and so
  a scope's `vertical` — carry the slug the app was installed under. When those diverge,
  `resolveVerticalVersion` filters a scope's bound version by the scope's slug and never
  finds it, so per-instance config delivery 501s and `substrat versions <slug>` returns
  nothing even though installs are serving. Diagnosing that took hours because nothing named
  the split.

  - **Control plane:** the config-delivery and reconcile 501s now return an actionable body
    that names the bound slug + version and the likely cause — a lineage fork (versions under
    a different slug), no pushed versions, or none promoted — instead of the bare
    "no deployment is bound". Computed only on the miss path.
  - **CLI:** `substrat versions <slug>` cross-checks installs (a slug with bound hostnames but
    zero versions prints a fork warning pointing at `package.json` `name` vs `substrat.slug`)
    and distinguishes "unknown slug" from "no versions". `substrat hostnames <slug>` prints the
    reverse warning when a slug has hostnames but no pushed versions.

  Diagnostics only — preventing the fork (consistent push/install identity) is tracked
  separately.

- Updated dependencies [99af6b6]
- Updated dependencies [070f4dc]
  - @substrat-run/contracts@0.32.0
  - @substrat-run/kernel@0.32.0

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

- 0d79662: Multi-scope Manyfold, D2: the platform can drain Manyfold's site-creation intents end-to-end.

  Wires the platform drain (Phases B2/C) to the vertical over its `/internal` surface, completing the
  loop from D1's `request-site` producer:

  - **Manyfold worker** exposes `GET /internal/platform-requests` and
    `POST /internal/platform-requests/settle` (platform-secret gated), backed by the CP-less
    `host.listPlatformRequests` / `settlePlatformRequest` (B1) — the scope's DO lives in the vertical's
    own deployment, so the platform pulls its intents from here. Plus `POST /api/sites`, which runs
    `manyfold/request-site` as the caller (its own `content:manage-sites` gate) and returns `202` + the
    request id, tagging the response with `x-substrat-platform-request` for the router kick (Phase D3).
  - **`VerticalClient.listPlatformRequests` / `settlePlatformRequest` now take `tenantId`** (the CP-less
    vertical host reads by `(tenantId, scopeId)`); `drainScopePlatformRequests` passes it from the
    drained scope's context. A small signature change to the just-added B2 methods, contained to the
    drain path.

  So a `request-site` intent is now picked up by the periodic sweep (C) and provisioned via
  `provision-sibling` (B2), appearing in the M2 site registry within a sweep cycle. The low-latency
  router kick and the "New site" UI are Phase D3. Refs #358.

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

### Patch Changes

- Updated dependencies [fbf0704]
- Updated dependencies [41d01f6]
- Updated dependencies [50d9260]
- Updated dependencies [0e9eba7]
  - @substrat-run/contracts@0.31.0
  - @substrat-run/kernel@0.31.0

## 0.30.0

### Minor Changes

- 49db0a1: Self-serve multi-scope, M1: add a sibling scope to an app the tenant already runs.

  New builder-reachable, tenant-narrowed `POST /tenants/:tenantId/scopes` route on the control
  plane. It authorizes by `parentScopeId` — the existing app scope must belong to the caller's
  tenant, which proves the entitlement — and the new scope INHERITS that app's vertical and
  jurisdiction, so a caller can never name a vertical it does not already run. It then runs the
  same provision → materialize-instance (K-31) → activate sequence `createApp` runs for an app's
  first scope. A builder is confined to its own tenant (foreign tenants read as 404, K-3
  existence-hiding); staff may target any tenant. No site-count quota is enforced yet — an open
  product question tracked in the design doc. The dashboard's `TenantNarrowedControlPlane` gains
  an `addSiblingScope` method over the new route.

  Also pins a regression (#355): `provisionScopeLocal` applies a scope's module migrations at
  provision time — own tables created and journaled before any first `getScope` — so a
  freshly-provisioned scope is never born content-less.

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

- 866c46d: Per-PR preview instances for private verticals (preview-and-snapshots.md §2/§9, D-43).

  Open a PR → a preview instance running the PR's pushed code against a **fork of the
  tenant's prod data**, on its own `<label>--pr-N.<base>` URL; close the PR → it's reaped
  (with a per-preview `expiresAt` as the GC backstop). Also drivable by hand from the CLI.

  - **control-plane-api**: `orchestratedPreview` + three builder-reachable routes —
    `POST/GET/DELETE /verticals/:slug/previews`. Create forks the source prod scope (the
    §9 cross-version path: export from where prod data lives → import into the PR version's
    deployment), binds the pushed version to the fork, and mints a non-canonical preview
    hostname; delete delegates to the existing fork-reap. Gated `global`-jurisdiction only
    (K-32) with the canonical audited export path. Private verticals only — a private
    push self-admits (D-36), so no admission relaxation is needed.
  - **cli**: `substrat preview create|delete|ls`. `create` pushes the working tree, then
    forks + binds; re-running the same `--tag` rebinds onto the same fork so a PR's
    successive pushes roll migrations forward on one copy (`--refresh` re-forks). Uses the
    existing tenant-scoped push token — no new credential.
  - **dashboard**: the generated `substrat-deploy.yml` gains `pull_request` jobs —
    create/update the preview on open/synchronize (and comment the URL back), reap it on
    close — alongside the existing push-to-branch prod deploy.

### Patch Changes

- Updated dependencies [a698959]
- Updated dependencies [67be7c7]
  - @substrat-run/contracts@0.30.0
  - @substrat-run/kernel@0.30.0

## 0.29.0

### Minor Changes

- a650d52: Dashboard permissions view + version-to-version admission diff (#336, D-39).

  The permission registry a vertical declares has shipped inside the deploy manifest
  since #299 (`manifest.registry`: keys+descriptions, role templates, entity-grant
  shapes), but nothing consumed it — a tenant installing or updating an app could not
  see what permissions and roles it declares. This adds the tenant-facing view #299 left
  as a follow-up, with no new backend plumbing beyond a read path.

  - **control-plane-api**: a new owner-narrowed `GET /verticals/:slug/versions/:id/registry`
    reads one version's declared permission surface out of its retained manifest (null for a
    pre-#286 version, or one that declares no surface). Owner-narrowed exactly like the
    versions list — a builder reading a vertical it does not own gets a 404. Read-only: the
    promotion permission-diff checkpoint stays the human gate.

  - **dashboard**: `GET /api/apps/:scopeId/permissions` resolves the registry of the version
    the app actually runs (its pinned version, the router's truth) plus the prod-head update
    target's, through the tenant-narrowed control plane (connected) or the retained manifest
    (embedded). A new **Permissions** tab renders the declared surface — keys grouped by
    declaring engine (key → description → the roles that hold it), role templates, and
    entity-grant **shapes** (the per-principal grants themselves stay a runtime concern) —
    and, when an update is available, a version-to-version diff flagging new/removed/
    re-described keys and **widened roles**. Absent-registry (D-28 optional), no-roles, and
    no-running-version cases render explicitly rather than crashing.

  This is the tenant-facing rendering of the permission-diff human checkpoint: the tab
  displays, but approving a widened role stays a human decision made when updating on the
  Deployments tab.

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

### Patch Changes

- @substrat-run/contracts@0.29.0
- @substrat-run/kernel@0.29.0

## 0.28.0

### Minor Changes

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

### Patch Changes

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

- 03839ec: Unmapped 5xx from the control plane are now logged server-side, so a `substrat push` that
  fails with a bare `500 {"error":"internal error"}` is diagnosable without reproducing it.

  `mapError` deliberately returns a GENERIC body for any throw whose message it does not
  recognise (an unreviewed message on a cross-tenant surface must disclose nothing). Until now
  nothing recorded WHAT threw either, so an unmapped failure was opaque from both sides. The
  concrete case that surfaced this: a single registry row with malformed `env_spec`/`install_spec`
  JSON makes `mapVertical`'s `JSON.parse` throw a `SyntaxError` (not a `ZodError`, so it skips the
  400 branch) — and because `ownerOf` → `listVerticals` maps every row on the pre-upload owner
  check, that one bad row 500s _every_ builder deploy with no detail.

  `onError` now emits `control-plane.unhandled { method, path, detail, stack }` for any 5xx before
  returning the generic body. The client response is unchanged (still generic — nothing is
  disclosed); the worker tail now names the cause. Mapped 4xx are honest refusals and stay unlogged.

- Updated dependencies [2bdd22b]
  - @substrat-run/contracts@0.26.0
  - @substrat-run/kernel@0.26.0
  - @substrat-run/psl@0.2.0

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

- 487db9a: Deploy-failure reporting is honest end-to-end (#307). A `substrat push` of a vertical that
  throws at module import time (e.g. an "api catalog drift" self-check) builds, dry-runs clean,
  uploads, and is then refused by Workers-for-Platforms with CF 10021 — and the failure that
  came back was undiagnosable in two ways.

  - **The upstream error was truncated mid-token.** The WfP error body was clipped with a bare
    `body.slice(0, 400)`, so it ended `…eka/set-budg` — no marker, no closing brace, the rest of
    the list invisible, and no way to tell a real operation name from a severed string. A new
    `clip(body, max = 2000)` helper carries the body through whole up to a generous cap and, when
    it must clip, appends an explicit `… [truncated, N chars omitted]` instead of cutting silently.

  - **A bad bundle read as a platform outage.** Every upload failure collapsed to a `502`, even a
    Cloudflare `4xx` that is the builder's own script being refused — sending the reader hunting
    for a platform problem first. The uploader now throws `DeployUploadError` carrying the upstream
    status (part of the deploy seam, `upstreamStatusOf`), and the deploy endpoint answers a runtime
    `4xx` as `422 deploy rejected` (well-formed HTTP, semantically refused — the builder's fault),
    keeping `5xx`/unknown as `502 deploy upload failed`.

  Also clarified: a version **label is consumed only on a successful upload**. The endpoint records
  the pending version _after_ the upload returns, so a push that fails at the upload step never
  registers the label and the same `--version` is reusable on retry (documented in
  self-serve-deploy.md §5). Booting the isolate at build time to catch import-time throws locally
  (the issue's third ask) is intentionally not done here — it would add a Workers runtime dependency
  to the CLI; the honest remote error is the mitigation.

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
- 92d1aa1: The platform delivers a tenant's entitlements WITH provisioning, so a dispatched vertical
  projects them (#310) — completing the seam #304 left open.

  #304 projected entitlements into a scope but left the platform→dispatched-vertical path un-wired:
  a freshly provisioned CP-less scope received no entitlements, so its `entitlements_enforced` marker
  stayed off and the gate trusted upstream (only expiry, carried on the row, enforced locally).

  - **`ProvisionInstanceInput` gains `entitlements`**, delivered on the provision payload.
  - **The control-plane gathers them itself** at the single provision choke point
    (`POST /verticals/:slug/instances`) via `admin.listEntitlements` — platform-authoritative, never
    trusting the caller's body. Console and dashboard both route through that endpoint, so one
    injection covers every production path.
  - **The demo verticals (callout, meridian, manyfold)** parse `entitlements` (reusing the
    `entitlementGrant` contract) and hand them to `provisionScopeLocal`, which projects them and flips
    enforcement on.

  Propagation of a later grant/revoke to an already-live dispatched worker **rides a re-provision**
  (the idempotent K-31 call, the same channel role-definition changes use) rather than a new
  push-on-grant fan-out; expiry keeps enforcing locally meanwhile. A dedicated push channel stays
  available if a future SLA needs sub-re-provision revocation latency. Decision D-42.

- d4bf108: The workspace pin travels with a push and is honored, never silently reinterpreted. The
  CLI sends the project's pinned workspace (`substrat.tenant`) as a form field alongside
  the bundle; the deploy route resolves who the push is FOR before anything reaches the
  namespace. For a builder the pin must match the authenticated workspace — a mismatch is
  a 403 naming both sides, instead of a push that lands somewhere the project didn't say.
  For staff the pin is what was previously dropped on the floor: a pinned staff push now
  claims `<tenantSlug>/<slug>` owned by that tenant — prefixed, dashboard-visible, and
  self-admitting, exactly as the equivalent builder push — closing the dual-hat footgun
  where a staff-roster account (which can never authenticate as a builder, staff being the
  superset tried first) pushed verticals its own workspace could neither see nor
  self-serve. A bare slug already owned by the pinned tenant stays addressable as itself;
  unpinned staff pushes keep the platform-owned behavior; old CLIs that send no pin are
  unaffected on every path. `effectiveSlug` is now idempotent so a builder may address its
  own vertical by the full registry id a deploy response returns, and the CLI's same-run
  `--promote` uses exactly that id (with the version bump computed across both the
  prefixed and legacy-bare lineages).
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

### Patch Changes

- b06730e: Fix the in-place serve failing with "held no modules" on promote (#308). The WfP content
  reader (`createWfpModulesFetcher`) read the bundle back from a version's archive script and
  kept only parts where `value instanceof File`, with no `else`. But Cloudflare's `GET /content`
  is not an echo of the upload: a multipart module part whose `Content-Disposition` carries no
  `filename=` is exposed by the web-standard `FormData` parser (workerd and undici alike) as a
  **string**, not a `File`. Every such part was silently dropped, `modules` came back empty, and
  promote failed the in-place serve — the version was admitted but never served, leaving scopes
  pinned to the previous code.

  The reader now accepts both shapes: a string part becomes a module (`TextEncoder`-encoded),
  a `metadata` part (if present) is skipped, and the "held no modules" error reports the
  content-type and received part names so a future read-back that yields nothing is diagnosable
  from one log line. Regression test added with a hand-built multipart body that omits
  `filename=` — the shape the prior fixture, which passed filenames explicitly, could never
  reproduce. Introduced by the in-place deploy path (#286 / #287).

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

### Minor Changes

- 983c06d: Identity-mirror routes (`PUT`/`DELETE /tenants/:tenantId/identities`): the seam the
  Dashboard writes builder identity links through, so the shared plane's whoami/builder
  auth can resolve a CLI session to its workspaces. Service/staff only — not in the
  builder allowlist.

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

- Updated dependencies [b23c0a7]
- Updated dependencies [81e9408]
  - @substrat-run/contracts@0.16.0
  - @substrat-run/kernel@0.16.0

## 0.15.0

### Minor Changes

- 297e057: Observability, views 1–3 of design/observability.md — piggyback Cloudflare, stamp
  what only we know:

  - **Seam + Cloudflare reader** (`control-plane-api`): a provider-neutral
    `ObservabilityReader` contract (service/namespace vocabulary, never
    script/dispatch-namespace) with `createCfObservabilityReader` as the injected
    Cloudflare implementation (GraphQL invocation analytics + the Workers
    Observability telemetry query API) — the `DeployVerticalFn`/`wfp.ts` pattern, so
    an APM/OTel backend can slot in behind identical routes later. Two staff-only
    proxy routes: `GET /observability/metrics` and `GET /observability/logs`
    (501 when no backend is configured; deliberately not in `BUILDER_ROUTES`).
  - **Router**: one Analytics Engine datapoint per resolved request — index
    `tenantId`, blobs `(vertical, scope, surface, statusClass, rayId)`, doubles
    `(durationMs, status)` — plus a structured JSON log line with the same fields.
    The router is the only place that knows which tenant a request belonged to;
    written now so tenant-keyed history accrues before any tenant-facing read path
    exists. Metering never fails a request, and error paths are counted.
  - **WfP uploads**: pushed verticals get `observability: { enabled: true }`, so
    builder logs exist to query.
  - **Console**: an Observability fleet view — per-service invocations, error
    rates, CPU quantiles, and a row-click recent-logs panel.
  - **Dashboard**: a Traffic panel on the Verticals view showing the team's own
    deployed versions (requests/errors/CPU + recent logs). Owner-narrowing lives in
    `TenantNarrowedControlPlane`: metrics rows are filtered to owned deployment
    refs and mapped back to (vertical, version); a logs query for an unowned ref
    answers `[]` without ever reaching the plane.

  Deploy notes: the control plane's `CF_API_TOKEN` additionally needs **Account
  Analytics: Read** and **Workers Observability: Read**; the router redeploy picks
  up the `substrat_router` AE dataset binding (auto-created on first write).

- d93e690: Detachable vertical auth (docs/architecture/vertical-auth-detach.md): auth moves out of the
  verticals and becomes an install-time choice — a team Auth Server app or any external
  OIDC issuer — with `builtin` (embedded Better Auth) as the unchanged default.

  **auth-server** is now a real multi-instance vertical: one issuer DO per scope behind
  the router (own users, signing secret, JWKS per install), the fixed-name single issuer
  standalone. It implements the K-31 surface (`/internal/provision`, `/internal/configure`)
  and answers unknown `/internal/*` paths with JSON — never the SPA fallback that
  surfaced as "Provisioning failed — internal error".

  **Config delivery seam** (control-plane-api): `VerticalClient.configureInstance` +
  `POST /tenants/:t/scopes/:s/configure` deliver per-instance config to the deployment
  holding the scope's DO (bound-version resolution, 501 when there is nowhere to deliver);
  `ProvisionInstanceInput` gains optional `config` so an app arrives configured
  atomically. The dashboard Env tab now delivers after authoring (`delivered` flag).

  **RP flow** (vertical-auth): `oidcRpAuthProvider` — the full server-side
  Authorization-Code + PKCE relying party as an `AuthProvider`, cookie sessions signed
  with a per-tenant DO-minted secret, bearer fallback for API clients. The IdentityDO
  stores platform-delivered per-scope config and keeps the provider-agnostic
  `sub → principal` directory (TOFU owner claim + invites) under every mode. Meridian
  selects its provider per scope from the delivered `substrat:auth`; its SPA renders a
  redirect sign-in and invite-accept in OIDC mode. jose is bumped to v6 so node JWKS
  fetching goes through `fetch`, matching workerd.

  **Install-time identity** (dashboard): the New-app form's Identity section — builtin,
  a team Auth Server (the app is auto-registered there via RFC 7591 dynamic client
  registration against its real bound hostname), or an external issuer. Wiring failures
  mark the app failed with the reason on its audit trail.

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

- 7ed3015: The dashboard Data tab works for Auth Server apps ("Couldn't load the database — internal error").

  **auth-server** now implements the §5.4 introspection verbs (`GET /internal/tables`,
  `GET /internal/tables/:table`): the issuer DO's Better Auth SQLite is a real per-scope
  database, and it answers the same two table-shaped, platform-gated reads a ScopeDO does.
  Secret-bearing columns are redacted inside the DO before anything crosses its boundary —
  password hashes, session tokens, OAuth tokens/client secrets, JWKS private keys, and the
  issuer's own signing secret (`config.value`, which also carries delivered `cfg:` entries
  such as ADMIN_PASSWORD) all come back `[redacted]`; ids, emails, timestamps and row
  counts stay readable.

  **control-plane-api**'s error boundary now passes a `ControlPlaneError` through verbatim
  (status + message) instead of collapsing it into the generic 500 "internal error". A
  vertical's honest refusal — e.g. a 501 for a verb it does not implement — reaches the
  dashboard as itself; routes that already hand-caught it are unchanged.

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

- a1c7649: **A read-only "Data" tab: browse an app's own database from the dashboard.**

  Cashes in the seam kernel-design §5.4 reserved as the _admin-query RPC_ — a grant "is a
  tuple in the scope's own database and needs an admin-query RPC" — as two narrow,
  read-only `HostAdmin` primitives, `listScopeTables` and `readScopeTable`, and surfaces
  them as a **Data** tab on the app detail view (list tables, page through rows).

  Read-only and table-shaped **by construction**: the caller picks a table from the live
  schema plus a bounded page — there is no user-supplied SQL, so there is no write path to
  forge the spine and no injection surface. The `_substrat_*` spine reads back too, flagged
  `system` so the UI groups it apart from the vertical's own tables. Every read is audited
  (K-24) and fails closed on a mismatched `(tenantId, scopeId)` pair (K-3).

  **Reaches the data where it actually lives.** One dashboard app = one scope = one
  Durable Object = one database. In embedded mode the dashboard's own host owns that DO, so
  it reads directly. In connected/prod the scope's data DO lives in the _vertical's own WfP
  deployment_ (K-31), not the control plane's own (empty-module) scope host — so the
  control-plane `/tables` route **delegates to the vertical** through `VerticalClient`
  (`GET /internal/tables`), the mirror of `provisionInstance`. `getScopeRecord` does the
  K-3 check + audit and names the backing vertical; the same `verticals[slug] ??
resolveVertical` resolution provisioning uses reaches it; a co-located host falls back to
  reading its own scope DB. The dashboard never emits an empty `200` — a null from the
  platform surfaces as a clear `502` instead of an "Unexpected end of JSON input".

  Additive throughout: new optional `HostAdmin` methods implemented by both adapters (with
  a shared contract-tests suite), new `contracts` introspection schemas, and
  `/internal/tables[/:table]` on the vertical workers (Meridian, Callout). Editing rows and
  an arbitrary read-only SQL console are deliberately out of scope (fast-follows).

### Patch Changes

- f4ad677: **Data view: read a scope's BOUND version, not the prod channel.** The connected-mode
  `/tenants/:t/scopes/:s/tables` introspection route delegated to the vertical resolved by
  the vertical's `prod` channel. But each `substrat push` is a separate Workers-for-
  Platforms script with its own Durable Object namespace, so a scope's data DO lives in the
  deployment of the version it was **bound** to (`scope.verticalVersionId`) — the same one
  the router serves it from. Once an installed app lagged prod, introspection resolved to
  the prod deployment and read an empty DO.

  Adds an optional `resolveVerticalVersion(slug, versionId, actor)` to `ControlPlaneApiOptions`;
  the route now prefers it (keyed by the scope's bound version), falling back to the
  prod-channel `resolveVertical` for a scope with no bound version, then to the host's own
  scope DB. Behaviour is unchanged for a freshly-installed app (bound == prod). Closes #220.

- Updated dependencies [6a7768a]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
  - @substrat-run/contracts@0.14.0
  - @substrat-run/kernel@0.14.0

## 0.13.0

### Patch Changes

- Updated dependencies [74c9d7b]
  - @substrat-run/kernel@0.13.0
  - @substrat-run/contracts@0.13.0

## 0.12.0

### Minor Changes

- 05291fa: **Builder authz on the control-plane API (builder-plane.md Phase 2).** A second principal
  kind — a _tenant user_ — joins staff/service on the same surface, confined to the
  vertical-management routes and to the verticals their tenant **owns** (the `owner_tenant`
  column from Phase 1b). The mechanism ships tested against a stub; the real builder-session
  reader (session → user → selected tenant) and CLI wiring land with Phase 3.

  - **`authenticateBuilder?: BuilderAuth`** — a new, optional `createControlPlaneApi` option
    resolving a request to a `{ actor, tenantId }` builder principal. Tried only after
    `authenticate` (staff/service) declines, so staff auth is **unchanged** and remains a
    superset. Absent ⇒ the surface is staff/service-only exactly as before.
  - **Fail-closed confinement** — a builder reaches only an explicit allowlist of
    vertical-management routes (`GET`/`POST /verticals`, `…/versions`, `…/channels`, promote,
    deploy). Everything else — tenants, scopes, hostnames, admin-log, instance provisioning,
    and `versions/:id/{admit,reject}` — is `403` for a builder. Default-deny by design: a
    route not on the allowlist denies builders (a missing feature), never escalates.
  - **Ownership checks** — register/deploy **claim** an unregistered slug for the caller's
    tenant or require they already own it (`403` otherwise); publish/promote require ownership;
    `GET` of an unowned vertical is `404` (indistinguishable from absent, K-3's reflex). The
    owner is stamped from the principal, never trusted from the body. Staff pushes preserve the
    existing owner rather than clobbering it.
  - **Model B, staff keep the prod gate** — a builder self-serves `dev`/`staging` promotion;
    **`prod` promotion and admission stay staff-only**, the trust boundary self-serve-deploy.md
    §3 draws.
  - **`GET /verticals`** is filtered to the caller's owned verticals for a builder; staff see
    the whole registry.

  Internally the auth middleware now sets both `actor` (the audited subject, unchanged for
  every HostAdmin call) and a new `principal` (the authz distinction) — existing routes are
  untouched. `errors.ts` maps the Phase-1b claim conflict (`is owned by …`) to 409.

  Verified: control-plane-api suite (71) incl. a new builder-authz matrix — claim, cross-tenant
  refusal, list filtering, non-prod self-serve, staff-only prod/admit, deploy-path claim — and
  the control-plane worker suite (13) both pass; `pnpm -r typecheck` clean.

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

- 7070588: **Push forwards `compatibility_flags`, and the deploy endpoint surfaces upload failures.**

  A pushed vertical that needs a compat flag — `nodejs_compat` for Better Auth / any `node:*` import — was being uploaded **without** it: the CLI manifest, the deploy schema, and the WfP metadata all carried only `compatibility_date`. So the script couldn't start, Cloudflare rejected the upload, and `deployVertical` threw — which the generic handler flattened into an anonymous `500 {"error":"internal error"}`, undiagnosable without worker logs. Callout hit exactly this.

  - **`compatibility_flags` now travels end to end**: `substrat push` reads it from `wrangler.jsonc` into the manifest (`deployManifest`/`VerticalBundle` gain `compatibilityFlags`), and `createWfpUploader` emits it in the script metadata.
  - **The deploy endpoint wraps `deployVertical`** and returns **`502 { error, detail }`** with the runtime's actual message (the builder is authenticated — this is platform/runtime error detail, not a bad request), plus a `console.error`, instead of a blank 500.

  Verified: control-plane-api suites pass, including new tests that `nodejs_compat` survives to the uploader and that an upload failure surfaces as a 502 with detail.

- 66e752b: **Add the deploy seam: `POST /verticals/:slug/deploy` (self-serve-deploy.md foundation).**

  A `substrat push` uploads a _built_ worker bundle to this endpoint, which validates the
  **sandbox contract**, forwards the bundle to an injected uploader (the host holds the
  Cloudflare credential — the builder never does, D-34), and records a **pending** version.
  A push is not a deploy; admission still gates serving.

  - New `deployVertical?: DeployVerticalFn` option — injected so the package holds no
    Cloudflare SDK and is unit-testable with a fake. Absent ⇒ the route 501s.
  - `assertSandboxContract` (self-serve-deploy.md §4): refuses an upload whose declared
    bindings would reach platform infrastructure — a `CONTROL_PLANE` binding, a cross-script
    DO binding, or a service binding to a platform worker → `403`. Structural refusal, not
    code inspection, is the primary defence against untrusted bundles.
  - `deploymentRef` is `<slug>-<versionId>` (a lowercased ULID) — a valid Cloudflare Worker
    script name, unlike the `@version` label the RFC sketched (`@`/`.` are illegal in script
    names). The human label stays on the version record.
  - Exports `assertSandboxContract`, `deployManifest`, `deploymentRefFor`, and the
    `DeployVerticalFn` / `VerticalBundle` types for hosts to implement the real uploader.
  - `createWfpUploader({ accountId, namespace, apiToken })` — a `DeployVerticalFn` that
    uploads the bundle into a Workers-for-Platforms dispatch namespace (pure `fetch` +
    `FormData`, so it runs in a Worker or node). Wired into `apps/control-plane` (behind the
    `CF_API_TOKEN`/`CF_ACCOUNT_ID` env) and the dev server. The `tools/substrat-push.mjs` CLI
    builds a vertical and pushes it to `/verticals/:slug/deploy`.
  - New `resolveVertical?: (slug, actor) => Promise<VerticalClient | undefined>` option — the
    provisioning dispatch swap (orchestration.md §5.4), tried after the static `verticals` map.
    `apps/control-plane` resolves a pushed vertical's `prod` version → `env.DISPATCH.get(ref)`,
    so `POST /verticals/:slug/instances` reaches a pushed vertical with no redeploy.

- cedaf1a: **Deploy path forwards a vertical's own D1 bindings (self-serve-deploy.md §4).**

  A `substrat push` now carries a vertical's `d1_databases` through to the Workers-for-Platforms upload, so a pushed vertical actually has its own data stores — not just its `ScopeDO`. This is what a CP-less vertical like Callout needs for its Better-Auth `AUTH_DB` to exist on the deployed worker.

  - **`DeclaredBinding` / `deployManifest`** gain an optional `id` — a `d1` binding's `database_id`, which previously would have been stripped at manifest parse.
  - **`tools/substrat-push.mjs`** maps `wrangler.jsonc`'s `d1_databases` to `{ type: 'd1', name: <binding>, id: <database_id> }` bindings alongside the DO bindings; `createWfpUploader` already forwards the binding set verbatim into the script metadata, which is the shape Cloudflare expects for a D1 binding.
  - **`assertSandboxContract`** still refuses only the platform's infrastructure (`CONTROL_PLANE`, service bindings, cross-script / foreign DO classes); a vertical's own `d1` store falls through and is allowed, matching §4 ("no `AUTH_DB` it did not create" — its own is fine). Documented open question: this check doesn't yet prove the vertical _owns_ the declared `database_id` rather than pointing at another tenant's DB — under model B that gap is closed by human admission, and by per-vertical store provisioning when self-serve opens wider.

  Not covered here (a separate mechanism, tracked next): **static assets.** A pushed vertical's SPA is not a binding — Cloudflare uploads it via a blake3-hashed assets-upload-session, which needs a server-side implementation in the uploader. Callout still needs that before it serves its UI from the dispatch namespace.

  Verified: control-plane-api suites pass, including a new deploy test that a `d1` binding (with its `database_id`) is accepted by the sandbox contract and forwarded to the uploader.

- 0de890b: **The platform injects `PLATFORM_SECRET` + `ROUTER_SECRET` into every pushed vertical.**

  A pushed vertical needs the platform's shared secrets to _verify_ inbound calls — `PLATFORM_SECRET` to accept the control plane's `/internal/provision` (K-31), `ROUTER_SECRET` to trust the router-asserted node (K-27). But `wrangler secret put` can't target a WfP dispatch-namespace script, so there was no clean way to set them per-vertical. And they aren't the builder's secrets — they're the platform's.

  - **`createWfpUploader` gains `injectSecrets`** — a name→value map added as `secret_text` bindings on every uploaded script. Injected server-side, _after_ the §4 sandbox check on the vertical's declared bindings (the platform is granting verification secrets, not the vertical reaching for a platform binding). Empty values are skipped.
  - **The control plane passes `env.PLATFORM_SECRET` + `env.ROUTER_SECRET`** into the uploader, so a pushed vertical is provisionable + servable with zero per-vertical secret setup.

  Set both on the control plane, redeploy, and re-push a vertical — it comes up holding the secrets it needs. Verified: control-plane-api suites pass, including new tests that the secrets land as `secret_text` bindings beside the vertical's own, and that an unset one is skipped.

- d5a7d5e: **Expose the vertical + version registry over the control-plane HTTP API (orchestration.md Phase 1a).**

  The registry data model — verticals, versions, channels, admission, and the digest-diff
  promotion gate — was already built at the `HostAdmin` + adapter layer but had no HTTP
  surface. This adds thin pass-through routes so a staff caller (and the console) can drive it:

  - `GET/POST /verticals` — list, register
  - `GET/POST /verticals/:slug/versions` — list, publish (lands **pending**; body slug must
    match the path, K-3-style cross-check)
  - `POST /verticals/:slug/versions/:id/{admit,reject}` — the admission checkpoint
  - `GET /verticals/:slug/channels` + `POST /verticals/:slug/channels/:channel/promote` — the
    promotion checkpoint, which refuses a changed permission/migration digest unless
    acknowledged
  - `POST /tenants/:tenantId/scopes/:scopeId/version` — bind a scope to an admitted version

  `errors.ts` gains status mappings so registry refusals surface as `404`/`409` rather than
  `500`. No `deploy` route (the worker uploader) — that is Phase 2. The actor is still stamped
  from the authenticated request, never the body.

### Patch Changes

- 097a3aa: **`deploymentRefFor` is prefix-safe** — builder plane Phase 1 groundwork.

  A builder-owned vertical's slug will be `<tenant>/<name>` (builder-plane.md). The
  dispatch script name must stay Cloudflare-safe (`[a-z0-9_-]`), so `deploymentRefFor`
  now flattens the `/` (and any other stray char) to `-`. A bare platform slug is
  unaffected (`callout-<id>`), so it's fully backward-compatible.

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

### Patch Changes

- Updated dependencies [7e17b16]
- Updated dependencies [858912e]
- Updated dependencies [e4db6ed]
- Updated dependencies [e4db6ed]
  - @substrat-run/kernel@0.11.0
  - @substrat-run/contracts@0.11.0

## 0.10.0

### Patch Changes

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

### Minor Changes

- c9fe555: `VerticalClient` and `POST /verticals/:slug/instances` — the platform's side of K-31.

  Provisioning is control-plane-driven because only the vertical can create a usable
  scope DO: the DO class bundles the modules and lives in the vertical's own deployment.
  This is the mirror of `ControlPlaneClient`, pointing the other way — that one is a
  vertical talking up to the platform, this is the platform telling a vertical to act.

  Deliberately tiny. Provisioning is the only thing the platform asks a vertical to do,
  and every additional verb would be authority the platform holds over someone else's
  code.

  `createControlPlaneApi` takes an optional `verticals` map. A slug with no binding gets
  a **501** rather than a silent success: a control plane that does nothing while
  reporting success is worse than one that says it cannot. The vertical's own status is
  propagated rather than flattened to 500, because a 403 means the platform secrets do
  not match — a deployment error someone must act on.

### Patch Changes

- @substrat-run/contracts@0.8.0
- @substrat-run/kernel@0.8.0

## 0.7.0

### Minor Changes

- 017bb83: The hostname map is on the audited HTTP surface: `GET /hostnames`,
  `POST /hostnames`, `PATCH /hostnames/:hostname/status`.

  `resolveHostname` is deliberately **not** here. It is the router's per-request machine
  path, unaudited by design (K-24), and the router reads the directory directly. Putting
  it on the staff surface would either flood the admin log or quietly add an unaudited
  route to a surface whose whole claim is that it is audited.

  `ControlPlaneClient` is unchanged: that is the _vertical's_ client, and a vertical
  assigning itself a domain is not a thing we want to be possible.

### Patch Changes

- Updated dependencies [c54637b]
- Updated dependencies [8c48c93]
- Updated dependencies [33fb5dd]
  - @substrat-run/contracts@0.7.0
  - @substrat-run/kernel@0.7.0

## 0.6.0

### Minor Changes

- ea3c5de: Service auth for connected verticals, and a workerd fetch fix.

  - `serviceTokenAuth` + `SERVICE_TOKEN_HEADER` — a shared-token credential a
    vertical presents to register into the control plane (a service, not staff),
    and `firstPlatformActorAuth` to compose it with session/dev auth.
  - `ControlPlaneClient` gains a `serviceToken` option (sent as `x-service-token`).
  - **Fix:** `ControlPlaneClient` bound `globalThis.fetch` incorrectly, throwing
    "Illegal invocation" on workerd. It is now bound to the global scope, so the
    client works inside a Worker (over a service binding or plain fetch).

### Patch Changes

- @substrat-run/contracts@0.6.0
- @substrat-run/kernel@0.6.0

## 0.5.0

### Minor Changes

- 54c6583: Add the vertical-side connect seam and swappable staff auth.

  - `ControlPlaneClient` — a typed HTTP client that registers a tenant, entitlements,
    and scope into a separately-run control plane, plus `assertScopeActive`, a gate
    that fails closed on the directory's authoritative lifecycle (tenant-level
    cascade included). `fetch` is injectable.
  - `sessionPlatformAuth(readSession, resolveActor)` + `staffAllowlist` — the real
    `PlatformActorAuth` for platform staff, split so the auth provider and the staff
    roster are independent. Swapping the provider (e.g. to OIDC) changes only the
    session reader.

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
