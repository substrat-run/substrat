# @substrat-run/vertical-host

## 0.313.0

### Minor Changes

- dfd74fc: A sign-out the issuer sends is taken where the app is served: a copy that is not served answers that the app moved, and the router sends the request on.
- dfd74fc: An app's copy in the script it is moved to takes no call and runs no schedule until the app is served from it. An install is refused a move to a version released with an older kernel, with nothing changed: release it again with a current one. A move without its data is refused while either end holds a move that did not finish, and onto a script the app has been on before, or that a move took its data to. That holds for installs, previews and forks: move it there with its data. The clean-up of the old copy repeats its message to both copies, and reads where the app is served again, before it changes anything.

### Patch Changes

- cdc0570: A scope supervisor that checks signed peer calls also admits the one the control plane delivers from a queue, on the platform's own signature, so the setting can name an app. It stays off by default.
- c92e349: A scope whose app binds no sweeper now runs all of its recurring work from its own alarm: schedules, purges, job runs, executor retries and freshness checks. `VERTICAL_SWEEP_NET=retired:<apps>` on the control plane does the same for an app that still binds one. Without it, an app that binds a sweeper works as before.
- Updated dependencies [c92e349]
- Updated dependencies [4c84389]
- Updated dependencies [4c84389]
- Updated dependencies [4c84389]
- Updated dependencies [c92e349]
- Updated dependencies [c92e349]
- Updated dependencies [b1defe7]
- Updated dependencies [6779798]
- Updated dependencies [c92e349]
- Updated dependencies [483fbdd]
- Updated dependencies [dfd74fc]
- Updated dependencies [c92e349]
- Updated dependencies [cdc0570]
- Updated dependencies [e9d0958]
- Updated dependencies [3c33def]
- Updated dependencies [c92e349]
- Updated dependencies [6779798]
- Updated dependencies [4b125f4]
  - @substrat-run/kernel@0.313.0
  - @substrat-run/contracts@0.301.0

## 0.312.0

### Minor Changes

- 181b19d: Staff can ask for a rollback of a scope out of its facet that the scope's own wakes run, for a scope too large for one call, see how far it has come, and withdraw it, each in the admin log. An app version built before this is refused and not asked.
- 88ac57c: An app that ships both scope forms also starts where `SCOPE` binds the supervisor class alone, says there which scopes its facets hold, leaves a moved scope's old object asleep, refuses to provision a scope afresh that the caller says exists, and lets the platform read its rewind holds. Until the platform makes that change itself, a push or upload that binds `SCOPE` to `SupervisedScopeDO` is refused, and so is a push that carries `SupervisedScopeDO` without binding it as `SCOPE_SUPERVISED`.

### Patch Changes

- Updated dependencies [6c4c9eb]
- Updated dependencies [ac93a15]
- Updated dependencies [181b19d]
- Updated dependencies [61000f8]
- Updated dependencies [340787a]
- Updated dependencies [6c4c9eb]
- Updated dependencies [e775f4e]
- Updated dependencies [c7faa4d]
- Updated dependencies [c7faa4d]
- Updated dependencies [2763eda]
- Updated dependencies [e8c3de6]
- Updated dependencies [88ac57c]
  - @substrat-run/kernel@0.312.0
  - @substrat-run/contracts@0.300.0

## 0.311.0

### Patch Changes

- Updated dependencies [4355319]
- Updated dependencies [e8fe25b]
- Updated dependencies [3913966]
- Updated dependencies [a102a0a]
- Updated dependencies [0e8cacf]
- Updated dependencies [4506f1f]
- Updated dependencies [768d4c5]
- Updated dependencies [d4ebb3a]
  - @substrat-run/contracts@0.299.0
  - @substrat-run/kernel@0.311.0

## 0.310.0

### Minor Changes

- 84a5792: An app's own connector can say how often its connection is swept: `sweepEveryMinutes`, from 15 to 1440.
- 1bfa562: A moved scope is served only from the move's own copy, and only where that holds what the source confirmed: writes are refused while the route changes (503, `scope_moving`, send again), and the old copy takes none after it. The answer and the admin log name an end that could not be held (`sourceNotSealed`, `targetNotHeld`).

### Patch Changes

- 92c4e5d: A kept copy runs no schedules. A mark left on the copy a scope is served from is taken off by the move, the clean-up pass and the reconcile.
- Updated dependencies [84a5792]
- Updated dependencies [563c3e8]
- Updated dependencies [1bfa562]
- Updated dependencies [a94594d]
- Updated dependencies [43f73e0]
- Updated dependencies [a832c43]
- Updated dependencies [9a46499]
- Updated dependencies [0387215]
- Updated dependencies [b570c6b]
- Updated dependencies [386a14a]
- Updated dependencies [08b7e0d]
- Updated dependencies [b7b090e]
- Updated dependencies [c4e0120]
- Updated dependencies [ba25109]
- Updated dependencies [386a14a]
- Updated dependencies [386a14a]
- Updated dependencies [bb6d267]
- Updated dependencies [029464d]
  - @substrat-run/contracts@0.298.0
  - @substrat-run/kernel@0.310.0

## 0.309.0

### Minor Changes

- 840f478: An app's own connector can say that a connection waits for a person (`ConnectorWaitsForPerson`): the connection says what to do and since when, and is swept once a day until it works again.
- 93ba9b1: An app's own connector whose sweep fails before it began anything in its scope is run again in growing steps, up to six hours, as a sweep of the platform's own connectors is.
- 96f0143: A request that reaches a copy of a scope no longer served is refused with reason `scope_moved`, and the routes the platform mounts name the scope in `x-substrat-scope-moved`, so the router sends it once more to where the scope is served. A queued call refused that way stays pending for a later pass.
- 330e1b2: The message of every mail an app queues is cleared once its send is over, and the recipient and the refusal's reason 14 days later. Mail settled before this is counted, and cleared when the platform switches that on.
- d636999: Each install can limit how many new people its open sign-up admits a minute (#2773). `substrat.entry.signUp.rateSetting` names a `kind: 'count'` setting the provision module's `envSpec` declares; no value is no limit, `0` and any value that is not a whole number admit nobody, and the dashboard refuses a malformed one when it is saved. The count lives in the identity object's memory, and a newcomer past it is answered as when sign-up is closed. An app that sets `rateSetting` needs this release of `@substrat-run/vertical-auth` too: an identity object from an older one cannot count, so on an install with a limit a newcomer's sign-in fails.
- f4dc41d: A control plane can name the apps whose scope supervisors check a signed call themselves, one setting for relays and one for its own calls, off by default. An app whose release cannot take the check keeps the path it had, and the log says why. The setting for peer calls selects no app yet.

### Patch Changes

- 51b4a54: Running an install again for a scope in use now needs the app's owner of record, the install route takes only a scope recorded for that app, a rebind leaves data behind only for a scope still provisioning, and a refused reconcile says what to do.
- Updated dependencies [840f478]
- Updated dependencies [93ba9b1]
- Updated dependencies [ee56590]
- Updated dependencies [d636999]
- Updated dependencies [2f6fc25]
- Updated dependencies [504fc4d]
- Updated dependencies [1d8da41]
- Updated dependencies [157b7f9]
- Updated dependencies [733834c]
- Updated dependencies [0af1012]
- Updated dependencies [7499e3b]
- Updated dependencies [b1c6735]
- Updated dependencies [ad22f70]
- Updated dependencies [8346f3e]
- Updated dependencies [bc702a3]
- Updated dependencies [76e9c05]
- Updated dependencies [812b9cc]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [66a4ba3]
- Updated dependencies [46f0138]
- Updated dependencies [d636999]
- Updated dependencies [179d6f6]
- Updated dependencies [509b768]
- Updated dependencies [ad31b8b]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [e8185ac]
- Updated dependencies [1585e10]
- Updated dependencies [a3b7eb6]
- Updated dependencies [66dcf84]
- Updated dependencies [5088364]
- Updated dependencies [753904b]
- Updated dependencies [d636999]
- Updated dependencies [6eb27f5]
- Updated dependencies [f019d66]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [1d3906b]
- Updated dependencies [4061bd6]
- Updated dependencies [96f0143]
- Updated dependencies [330e1b2]
- Updated dependencies [d636999]
- Updated dependencies [f4dc41d]
- Updated dependencies [d636999]
- Updated dependencies [5703d7c]
- Updated dependencies [b8e14ae]
- Updated dependencies [8bd0a23]
  - @substrat-run/contracts@0.297.0
  - @substrat-run/kernel@0.309.0
  - @substrat-run/vertical-auth@0.59.0

## 0.308.0

### Minor Changes

- 0a1a47f: A dump carries the scope's views, filed under the first module table it carries, and says which kinds of object it looked for (`objectKinds`). A load drops every view before the tables and makes the dump's views again after everything else, refusing one that does not read; with `acceptSchemaLoss` it leaves such a view out and its admin row names it. A dump in which any module table does not say it looked for views is refused when the app's migrations its journal names make a view, unless a person passes `acceptSchemaLoss`. A move into a facet carries views, and refuses a view that does not read before it copies. A captured copy refuses a view made or dropped while it reads. The signed door holds a restore's `acceptSchemaLoss` to the signed body. `substrat scope restore` from a `.sqlite` says it looked for views only when the file holds one.
- 688053b: A removed setting is now removed from the running app too. `/internal/configure` takes `remove`, a list of app setting names, and answers the ones it removed through the new `onUnconfigure` hook (the worker door wires it to the identity directory's new `removeScopeConfig`); a `substrat:` entry is never removed this way. The control plane's configure route passes `remove` on and answers `removed`, only what the app confirmed, and `TenantPlane.unconfigureInstance` is the dashboard's call. Removing a named environment's own setting takes it off the environment's running app as well: a key it carries from production gets production's value (`fromProduction`), any other key is removed, and the answer says `removedFromApp`. A repeated removal asks the app again; a serve or a save reads the settings again after its delivery and takes off one removed meanwhile, and a removal hands back a value set meanwhile.
- 0a1a47f: A load (a restore, an import, a copy or a move) checks the dump before anything is dropped. A dump with no word about a module table's indexes and triggers, or one naming an index or trigger a load cannot put back, is refused with the names. A copy for trying (a fork, a preview, a snapshot) goes ahead past a trigger that writes, which a load does not put back, and names it: a fork in its answer and its import's admin row, a snapshot in its answer, a preview in its notes. A restore into a live primary scope and a dashboard import still refuse that. A file a person uploads (a dashboard import, or `POST /tenants/:t/scopes/:s/restore`) that names none of the app's indexes, triggers and views, as every export before they were carried and every masked one, loads as it did before, and the load's answer names what was not put back; an app on an older build cannot name them, and the dashboard says that it cannot. The admin row records the reason, and names them for a scope this host holds itself. Platform staff can load any governed restore anyway, a held backup's restore among them, with `acceptSchemaLoss: { reason }`, which the admin row records; a tenant's credential asking for it is refused with 403. A load's admin row names what the host that wrote it held of the scope that the dump does not. An app's object read for an older export pages by rowid, has a deadline, and throws on any failure but a refusal of the query.

### Patch Changes

- 0a1a47f: A copy of a scope carries bytes, infinite numbers and integers past 2^53: exports, backups, forks, moves and pulled files write them tagged, and a restore reads them back. An app built with an older kernel refuses such a copy and is named as the reason: push it again. A small integer in a column with no type may come back as a real, as before. A table whose INTEGER PRIMARY KEY is past 2^53 is refused by name. A masked export hands no bytes over. A restore refuses a file holding a value no column can hold, and changes nothing.
- Updated dependencies [0a1a47f]
- Updated dependencies [b3ce7d0]
- Updated dependencies [0a1a47f]
- Updated dependencies [92a68ef]
- Updated dependencies [0a1a47f]
- Updated dependencies [688053b]
- Updated dependencies [a0ed486]
- Updated dependencies [0a1a47f]
- Updated dependencies [8be06d9]
- Updated dependencies [239ba7f]
- Updated dependencies [0a1a47f]
  - @substrat-run/contracts@0.296.0
  - @substrat-run/kernel@0.308.0
  - @substrat-run/vertical-auth@0.58.0

## 0.307.0

### Minor Changes

- 686437a: The intent-journal read takes an optional `before` (an id, exclusive) and returns the rows older than it, newest first, so a reader can page back past one window.
- 0e6addb: contracts: `PLATFORM_LAKE_PRUNE_HANDOFF_MARK` and the stored manifest's `platformLakePruneHandOff`, which a push records for a bundle that can take its outbox prune from the pass.
  kernel: `outboxPruneHandOffAnswer`, `lateDays` and `lapDays` on the alarm prune's answer, and the sweep hands `eventDrainDelegate` the prune's own `due`, judged once.
  adapter-cloudflare: a scope takes its outbox prune from the pass (`takeOutboxPruneHandOff`) in its own prune hour, for the version the pass saw and with the pass's subscribers, under a lease its own clock caps; its alarm then deletes, re-checking all of it in the delete's transaction, and a plain prune takes the job back in its own. A facet, a copy carried to another script, a scope that is not active and one that has just loaded take none.
  control-plane-api: `LAKE_PASS_NET=on:<apps>`, honoured beside `LAKE_PASS_NET_COMPARED_SINCE` a week back, and `VerticalClient.takeOutboxPruneHandOff`.
  vertical-host: `/internal/prune-drained` hands the prune to the scope when the pass asks (`handOff`).
  kernel, adapter-cloudflare, control-plane-api, vertical-host: the hand-over carries the pass's retention (`retentionDays`; a scope handed none deletes nothing), and what the alarm deleted is written beside the delete and answered by the scope's visits (`alarmPruned`: how many, up to when, at when, and `upTo`, the rows deleted in all). The host records it as its own `pruneEvents` admin row and only then acknowledges it (`/internal/prune-report-ack`); the scope removes just the part acknowledged, and a report whose acknowledgement was lost or never heard is answered, and so recorded, again: a repeat is possible and a loss is not. A scope whose alarm never deleted reads and writes nothing more than before.

### Patch Changes

- Updated dependencies [d54fb0e]
- Updated dependencies [adc5505]
- Updated dependencies [25602b3]
- Updated dependencies [ab0b09f]
- Updated dependencies [34f87ae]
- Updated dependencies [7d695f3]
- Updated dependencies [77b86f0]
- Updated dependencies [1736fe1]
- Updated dependencies [338a7dc]
- Updated dependencies [6ddc333]
- Updated dependencies [8393ef7]
- Updated dependencies [be85fdd]
- Updated dependencies [a95cbfe]
- Updated dependencies [686437a]
- Updated dependencies [0e6addb]
- Updated dependencies [686437a]
- Updated dependencies [8393ef7]
- Updated dependencies [7b36667]
- Updated dependencies [d57ed61]
  - @substrat-run/kernel@0.307.0
  - @substrat-run/contracts@0.295.0

## 0.306.0

### Minor Changes

- 721fb23: A sign-in that gives someone no access here ends on the host's own page (who they are signed in as, what to do) instead of back on an app page that still says "sign in"; `noAccessPage: false` opts out.
  With `unbound`, `/api/me` answers `no-access` (with `ownerSeatUnclaimed`, `ownerAddressReserved`) to a signed-in person an unclaimed owner seat did not seat, instead of `needs-setup`.
  `<sub-auth-gate>` says when the owner seat is reserved for the address the app was installed with, without naming it.
  A scaffolded project opts in to `unbound` through `src/door.ts`.

### Patch Changes

- Updated dependencies [8402f91]
- Updated dependencies [255c2cf]
- Updated dependencies [a28b7fd]
- Updated dependencies [b1501d1]
- Updated dependencies [b215de7]
- Updated dependencies [e0b18eb]
- Updated dependencies [bce8bbd]
- Updated dependencies [721fb23]
- Updated dependencies [c7bcf32]
- Updated dependencies [f8504f4]
- Updated dependencies [29dd4a2]
- Updated dependencies [33199d9]
- Updated dependencies [60eaa24]
  - @substrat-run/kernel@0.306.0
  - @substrat-run/contracts@0.294.0
  - @substrat-run/vertical-auth@0.57.0

## 0.305.0

### Minor Changes

- 2840c18: A connector may declare `connect: 'app-scope'`: the app connects the provider from inside itself, one connection per scope, and the dashboard lists those connections instead of offering a Connect.
- 0f4d7e0: A restore, an import or a copy into a scope runs the recorded erasures again before the scope serves: each subject erased in the scope or in the copy's source, or still owed an erasure there, is owed before the load (`listShreddedSubjects` answers them with the tombstoned ones when asked with `{ owed: true }`, `OWED_ERASURE_SUBJECTS_SQL`) and erased again in the scope's own tables and spine copies, one transaction each, and until that is done nothing restored leaves the scope by any path (a call, the drain to the lake, a delivery, a job, an export, a snapshot or a move). The restore reports `erasuresReapplied`, `incomplete` with one `restore.erasure` ops-failure entry when erasing again failed, and `erasuresAfterServing` when an older deployment was erased after its load; the next call, wake or restore finishes an incomplete one. While it is unfinished every caller is told one fixed sentence (`OWED_ERASURE_REFUSAL`), the cause reaching only the scope's log and the ops entry as a code or class (`erasureFailure`, `erasureFailureClass`); calls inside `OWED_ERASURE_RETRY_GAP_MS` after a failed pass are refused without trying again, and the Durable Object retries on a back-off from 60 s to an hour (`owedErasureBackoffMs`) that starts over under other code. A list longer than one call is staged in pages (`OWED_ERASURE_STAGE_MAX`, `stageOwedErasuresLocal`, `/internal/owe-erasures`). `restoreErasureContractSuite` holds every adapter to it, and `erasureMod` is exported.

### Patch Changes

- Updated dependencies [2840c18]
- Updated dependencies [fa0059f]
- Updated dependencies [e702535]
- Updated dependencies [f09b9f5]
- Updated dependencies [6d3e5ff]
- Updated dependencies [9ccfe78]
- Updated dependencies [0f4d7e0]
- Updated dependencies [76b91ff]
- Updated dependencies [aa84aa8]
- Updated dependencies [0f4d7e0]
- Updated dependencies [60cddc2]
- Updated dependencies [99c4ba8]
- Updated dependencies [64771e3]
- Updated dependencies [e1ce495]
- Updated dependencies [0be1dcd]
- Updated dependencies [98d7898]
- Updated dependencies [abd45a0]
- Updated dependencies [00977f4]
- Updated dependencies [0f4d7e0]
- Updated dependencies [9ab57f5]
- Updated dependencies [ac1843a]
- Updated dependencies [a2fd25f]
- Updated dependencies [c241505]
- Updated dependencies [0f4d7e0]
- Updated dependencies [f09b9f5]
- Updated dependencies [6c90628]
- Updated dependencies [76b91ff]
- Updated dependencies [76b91ff]
- Updated dependencies [76b91ff]
- Updated dependencies [be108bd]
- Updated dependencies [a117541]
  - @substrat-run/contracts@0.293.0
  - @substrat-run/kernel@0.305.0

## 0.304.0

### Minor Changes

- e7fb2d3: A connected folder is opened for uploads on the platform's credential form, by whoever types the connection's key there; any other new key sets the connection's folders back to read. A connector can name where a binding points in its own words (`bindLabel`). New keys for one connection of an app's connector are written one at a time: a second one while the first is being stored answers 503 and can be tried again.
- e0e7f2a: An upload completes only into the folder it was started for, checked at completion: a `complete` proof may carry the folder (`directory`, `name`) the app derives now, and the platform refuses with `source_upload_folder_changed`, before the storage is asked and with the session left open, unless it is the folder the upload was started for. A key the binding's root no longer holds is refused the same way. No folder named behaves as before.

### Patch Changes

- Updated dependencies [761b652]
- Updated dependencies [59c46c2]
- Updated dependencies [97be55e]
- Updated dependencies [59c46c2]
- Updated dependencies [e963f85]
- Updated dependencies [3c69403]
- Updated dependencies [a3cf95f]
- Updated dependencies [e7fb2d3]
- Updated dependencies [e0e7f2a]
- Updated dependencies [ec31273]
  - @substrat-run/contracts@0.292.0
  - @substrat-run/kernel@0.304.0

## 0.303.0

### Patch Changes

- Updated dependencies [51781c5]
  - @substrat-run/kernel@0.303.0

## 0.302.0

### Minor Changes

- da86dc0: A rollback whose route back is refused after the facet's seal answers `conflict` with the reason `facet_route_refused`; a scope's move state says why (`routeBack`), and shows the route's last move by the scope's own wake (`lastWakeRoute`).
- f8ccb8b: kernel: `prunableOutbox`, the outbox prune's own judgement with nothing written, and the helpers a scope's alarm prune is timed and compared by (`outboxPruneHourStart`, `outboxSubscriberDigest`, `outboxPruneAlarmAnswer`).
  adapter-cloudflare: a scope judges its outbox prune from its own alarm, once a day in its hour, and deletes nothing; `pruneDrainedEventsCompared` sets that judgement beside the pass's prune over the same rows.
  control-plane-api: `LAKE_PASS_NET=compare:<apps>` and its pass line, and `VerticalClient.pruneDrainedEventsCompared`.
  vertical-host: `/internal/prune-drained` answers the scope's alarm prune beside its own when asked (`alarmCompare`).

### Patch Changes

- Updated dependencies [9e172b3]
- Updated dependencies [231b594]
- Updated dependencies [f1d77c4]
- Updated dependencies [a468dc3]
- Updated dependencies [da86dc0]
- Updated dependencies [f8ccb8b]
  - @substrat-run/kernel@0.302.0
  - @substrat-run/contracts@0.291.0

## 0.301.0

### Patch Changes

- 134aceb: The route that reads one person's data in a scope (`read-subject`) is held by the supervisor like the other routes. The platform's calls to it are held: with the signed relay on, it is admitted only for the arguments it was signed for.
- Updated dependencies [01a5799]
- Updated dependencies [2d63b53]
- Updated dependencies [534597b]
- Updated dependencies [22e6418]
- Updated dependencies [947427e]
- Updated dependencies [5eafbb8]
- Updated dependencies [c328ce1]
- Updated dependencies [22eb489]
- Updated dependencies [fff305a]
- Updated dependencies [c05eded]
  - @substrat-run/kernel@0.301.0
  - @substrat-run/contracts@0.290.0

## 0.300.0

### Patch Changes

- b85e9a8: The routes that read one scope (`tables`, `tables/:table`, `query`, `history`, `migrations`, `database-size`, `bookmarks`, `effects`, `dead-letters`, `undrained-events`, `invocation`, `cause`, `facets`, `lifecycle-flow`, `operation-series`) are held by the supervisor like the other transfer routes. The platform's calls to these routes are held: with the signed relay on, each is admitted only for the arguments it was signed for.

  A call to one of those routes keeps no replay record at the supervisor only when it is one of these reads: it changes nothing, so it is not spent once. Every other call, a GET that stamps a load or opens a capture included, is spent once. A GET that names no scope in its target is refused.

  The statements of a staff read an app declares (`/internal/staff-read/:name`) are held to the platform's call of that route, like the reads above.

- efec327: The routes the control plane calls that make several scope calls, run the app's own function or reach no scope method (the delivery broker's dead letter and queue and their moves, the owner seat's claim link and hand-over, a preview's recorded service accounts, a platform contract, a connector's invoke, a snapshot, a staff read, provision, environment seat, reconcile, the attachment sweep, a person's erasure, a scope's move into a facet with its withdrawal and rollback, a member's invitation, another app's events delivered, a scope's connector grants, the outbox prune, the delivery refill and a copy's carried service accounts) ask for the platform's verified caller when the signed platform switch is on. Off, which is the default, they answer as before. With the switch on and no platform keys, the app's log says so once. With the switch on, a nonce store that fails on one of these routes is answered as the store's fault (503, which the control plane resends) rather than as a refused caller; every other route is served as before.
- Updated dependencies [c8e76dd]
- Updated dependencies [f10ebe8]
- Updated dependencies [6fe27cc]
- Updated dependencies [efec327]
- Updated dependencies [c520326]
- Updated dependencies [6fee3b0]
  - @substrat-run/contracts@0.289.0
  - @substrat-run/kernel@0.300.0

## 0.299.0

### Minor Changes

- 93ffb1b: A route that runs in its facet can read from the platform: `door.platform` makes `listBindings`, `listOwnConnections`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress` through the door handle, for the handle's tenant and the routed scope, with no credential. An older host answers that the call is not available. The refusal at build now points at `door.platform`.

  A checkout's return urls are at most 5000 characters, as Stripe's Checkout Session holds them, and a unit amount at most 32, so no free string in the handle's call schemas is unbounded.

### Patch Changes

- 9855f17: A path is judged in one normal form. A credential binding that names paths admits a path only if it stays inside them as written and once normalised (percent-decoding repeated to a fixed bound, a backslash read as a slash, `;` parameters stripped, dot segments resolved), each reading of the path compared with the same reading of the bound path; a bound path that does not settle admits only a path written the same way under it. A binding that names none is unchanged. The invocation log decodes a path to the same bound before it redacts, and leaves out the segments past one that does not settle. The normal form is `@substrat-run/contracts/path-normal-form`.
- f6c8d5e: The routes that mark or clear a scope's copy mark, stamp or reopen drained events, re-drive an intent or a delivery, settle an intent, grant or revoke a connection's key, and move an import cursor (`mark-copy`, `clear-copy-mark`, `mark-drained`, `redrain-events`, `platform-requests/retry`, `executor-deliveries/retry`, `platform-requests/settle`, `connector-grant`, `connector-entity-grant`, `connector-revoke`, `import-cursor`) are held by the supervisor like the other transfer routes. The platform's calls to these routes are held: with the signed relay on, each is admitted only for the arguments it was signed for.
- cefef8f: The routes that deliver a scope's lifecycle, revoke one entity grant or capability, move one member's role, remove one member, take back one seat, switch a schedule and read the two switch statuses (`lifecycle`, `entity-grants/revoke`, `capabilities/revoke`, `members/role`, `members/remove`, `role-seats/take-back`, `system-switch`, `system-grants`, `peer-grants`) are held by the supervisor like the other transfer routes. The platform's calls to these routes are held: with the signed relay on, each is admitted only for the arguments it was signed for.

  With the switch off, a host from before the twin of a member door serves it by its plain method, as it did. A held call also carries no attribution beyond the one it was signed for.

- f934e95: An app whose routes run in their facet is refused at build when its routes call the platform's relay, naming the helper and what to use, instead of failing at the first request. The helpers (`listBindings`, `mailInAddress`, `listConnectLinks` and the rest) now say what is missing when they have no platform address.
  - @substrat-run/kernel@0.299.0

## 0.298.0

### Patch Changes

- 6b7847f: The routes that wipe what a carry left behind, read and let go of a kept copy, discard a stage and end a capture (`wipe-carried`, `kept-copy`, `kept-copy/release`, `kept-copy/discard`, `stage/discard`, `capture/end`): the platform's calls to these routes are held by the supervisor like those of the other transfer routes: with the signed relay on, each is admitted only for the arguments it was signed for.
- 0021fa5: The platform's calls to the transfer routes that carry a scope in pages (`export-page`, `export-changes`, `stage`, `stage-changes`, `restore-staged`, `load-marker`) are held by the supervisor like those of the other transfer routes: with the signed relay on, each is admitted only for the arguments it was signed for. The move between a scope and its facet is unchanged by this release.
- Updated dependencies [4cc6657]
- Updated dependencies [9b3aad2]
- Updated dependencies [2d0d332]
- Updated dependencies [8437631]
- Updated dependencies [2efcdae]
  - @substrat-run/contracts@0.288.0
  - @substrat-run/kernel@0.298.0

## 0.297.0

### Minor Changes

- 2aedd53: An app on the generated entry can be the master of an MCP chain (#4532): `substrat.entry.mcpApps` names a module exporting `mcpAppRoutes(c)`, and the entry hands `/api/mcp` the person's other apps through `workerDoor`'s new `door.mcpApps(routes)`, which exchanges the person's own bearer at this MCP endpoint, from whichever MCP client holds it (vertical-auth's new `presentedMcpBearer`), at the install's issuer for a token for each app. An entry that declares no `mcpApps` is unchanged.
- 4e0ab0f: `mountSourceUpload`: the five routes of a browser upload to the customer's storage (#4315), holding the open route's rules, and `ConnectionRequestError` keeps the platform's `source_*` reason and `Retry-After` (`problemReason`, `retryAfterSeconds`).

### Patch Changes

- 522c93d: A scope carried onto another script (a push to a preview, `scope bind`, adopt-serving, rebind) keeps its attachment text: the platform reads it from the source after the copy's last batch and takes it on the destination after the load (`/internal/attachment-text`), instead of the load queueing one extraction per attachment and leaving the text `pending` and out of search until a job driver has re-read every file. A row is trusted only for an attachment holding the same sha256; every other attachment is queued again, a source or destination without the route falls back to the old behaviour, and a store loaded or written meanwhile refuses the carry. Also fixes `carriesAttachmentText` being ignored by a load run in one transaction.
- b28e304: Readers of a problem document take its sentence from `detail`, not from the deprecated `error` duplicate beside it: the app-client's batch refusal, the CLI's hostname and restore refusals, the builder studio's calls, a peer call's refusal (vertical-host's peer client, the router, the local peer router), the platform email relay's, a vertical's refusal read by the control plane, the CLI's preview poll, and the generated browser client (which reads `detail` first, then an app's own `{ error }`). The field is still written; part 2 removes it.

  A refused restore now answers one sentence, headline and cause, in `detail`.

  The CLI's hostname and restore refusals, and the email relay's, still fall back to `error` for a control plane that answers it alone (an older one); a restore refusal prints the headline from `error` and the cause from `detail` when they differ, as the control plane's 422 for an unloadable dump sends them.

- cb3a91f: `mountSourceUpload` checks the person before it reads the body and stops a body with no declared length at the cap; both source routes answer a platform that could not be reached as `503 unavailable` with fixed wording, not the raw error (#4315).
- Updated dependencies [522c93d]
- Updated dependencies [0d97032]
- Updated dependencies [2aedd53]
- Updated dependencies [6015091]
  - @substrat-run/kernel@0.297.0
  - @substrat-run/contracts@0.287.0
  - @substrat-run/vertical-auth@0.56.0

## 0.296.1

## 0.296.0

### Patch Changes

- Updated dependencies [2bf8145]
  - @substrat-run/contracts@0.286.0
  - @substrat-run/kernel@0.296.0

## 0.295.1

## 0.295.0

### Minor Changes

- 127da4e: Uploads carry the delegation mark on both hosts, as reads do (#4315). Uploads to a customer's own storage (#4315): caps on starts per person (60 a minute, 1 000 an hour, in a scope) and per install (5 000 an hour, with one person's share across the install at 1 000), answered `rate_limited`, and the MCP mount withholds an answer carrying an upload proof as it does a read proof. The per-session ceiling is reserved when the proof is written, and complete has one, and it holds for the whole session. The typed-host sender for uploads is built whenever `SOURCE_ITEM_UPLOAD` is on. The switch `SOURCE_ITEM_UPLOAD` stays off.

### Patch Changes

- Updated dependencies [127da4e]
  - @substrat-run/contracts@0.285.0
  - @substrat-run/kernel@0.295.0

## 0.294.0

### Patch Changes

- Updated dependencies [11aea32]
  - @substrat-run/kernel@0.294.0

## 0.293.0

### Minor Changes

- 79a0e80: A peer call can name the contract it uses and one of its members instead of the app (`door.peerAs(c, { contract }, member, input)`): the directory resolves it through the install's binding for that contract and maps the member to the operation the bound install offers it through. The local broker, `devDelegate` and `substrat serve --peer` resolve it the same way. An entry may keep refresh tokens when its model uses a contract, with no app in `substrat.dependencies`.
- 24578bc: The platform signs uploads to a connection's storage (#4315): a SigV4 signer in contracts, held to AWS's test vectors; the five storage calls an upload makes, made by the platform to the connection's typed host through `sendToTypedHost`, the one path the header check takes too; and `presign.signing`, which names the key's fields (`injectAs: { as: 'sigv4' }`) in place of upload code. A connector's `upload` hooks are refused. Behind `SOURCE_ITEM_UPLOAD`, set in no environment.

### Patch Changes

- Updated dependencies [cafab59]
- Updated dependencies [79a0e80]
- Updated dependencies [24578bc]
- Updated dependencies [b431a22]
- Updated dependencies [666646d]
- Updated dependencies [3ecd905]
- Updated dependencies [b3bb51f]
  - @substrat-run/kernel@0.293.0
  - @substrat-run/contracts@0.284.0

## 0.292.0

### Minor Changes

- 1d32913: An app-defined connector may declare `oauth`: the platform runs its consent round (PKCE, one exact redirect address on the control plane, the connect state naming the person and the scope) and renews its token before injecting it, one renewal per connection at a time. Behind `APP_CONNECTOR_OAUTH`, set in no environment (#4806).
- 8d3530d: Staff can call a read an app declares it serves to staff (#4737). An app names each one in `staffReads` on `mountPlatformSurface`. A read gets no `env` and no host, only the scope's read-only console (`sql`), so it cannot write through what it is handed. `sql` refuses what the console hides (`hiddenQueryRefusal`) and takes bound values (`scopeQueryParams`, on both hosts' `introspectScopeQuery`), so a value staff gave is never read as SQL. It is served at `GET /internal/staff-read/<name>` and listed at `GET /internal/staff-reads`. The control plane serves it at `GET /tenants/:tenantId/scopes/:scopeId/staff-reads/:name`. Only staff may call it. The control plane checks that the scope belongs to the tenant, and asks only at that one route, so no other `/internal/*` route can be reached through it. It bounds the time to 30 s and the answer to 1 MiB, holds back any answer that contains the platform credential, and writes an `appStaffRead` access-log row naming the staff member before the app is asked, then a second row with the outcome (`VerticalClient.staffRead`, contracts' `staffReadName` and bounds).

### Patch Changes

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

## 0.291.0

### Minor Changes

- ed1a82f: An app-defined connector may declare a webhook (`webhook: { scheme: 'github' | 'slack-v0', secretField, handle }`): the platform verifies the provider's call with a secret the app's code never reads, bounds its size (and, for `slack-v0`, its age), answers a repeat it still remembers without running it (up to a day for `github`, ten minutes for `slack-v0`, the last 500 per connection, so a landing must be safe to repeat), answers the provider and only then hands the app the verified delivery, landing what it answers per scope. Behind `CONNECTOR_WEBHOOKS`, off in every environment (#4806, D-100).
- ac5928e: Uploads straight to the customer's own storage, end to end, behind a switch that is off (#4315). A connector may declare `upload` beside `presign` (its provider's limits, whether it honours conditional writes, and one hook per S3 step: start, parts, status, complete, abort), carried as the new `upload` connector-call role. Host code moves an upload on with `uploadSourceItem`; the platform redeems each step's proof with the app's deployment, builds the key from the bound folder, refuses a folder connected read-only, judges every link it hands back with the headers the browser must send, resumes from what the storage says arrived, completes from ListParts with `If-None-Match: *` where the server takes it (and on a server without conditional writes plans every upload as parts, so nothing reaches the name before its last look), and lands the file through the binding's operation as `content: 'at-source'`. An upload the browser never finishes is aborted from its connection's own alarm; nothing the platform did not record is touched, and no finished file is ever deleted.

### Patch Changes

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

## 0.290.0

### Patch Changes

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
- 741077c: A `decide` reply that reports no token usage is no longer free: its line counts the request bytes sent (`unit: 'request-byte'`) and is priced as an estimate, as `transcribe` prices audio. `scriptedDecisionBinding` moves to `@substrat-run/vertical-host/model/testing`, so a production entry cannot wire it in.
- 0690cc7: The MCP gateway reuses one token per app within a request and bounds how many calls to other apps one request may make (`MCP_APPS_LINE_CALLS_MAX`); `personTokenCache()` reuses a person's exchanged token for at most a minute (`PERSON_TOKEN_REUSE_SECONDS`).
- af4c31f: Short-lived read links to one file kept at the customer's own storage (#4315), behind a switch that is off. An app declares `sourceReads` and mints a single-use proof in an operation with `ctx.sourceItems.mintRead`, recorded in a new `_substrat_source_reads` spine table on both hosts (kept 90 days). A connector may declare a `presign` role; host code asks with `presignSourceItem` and opens a file with `mountSourceItemOpen`. The platform redeems the proof with the app's deployment, checks the minter's key again, judges the item inside the bound folder and the link itself, and chooses the response headers from the file name. `fileSourceChange.content` gains `'at-source'`. `PERMISSIONS.md` shows an app's source reads.
- ca17eeb: The header check for read links to a file kept at the customer's storage (#4315), behind the switch that is off. A connector's `presign` definition gains a required `sample` hook (the new `presign-sample` role) naming one file under the bound folder. The platform signs that file with test header values, reads one byte from the customer's server under the typed-host rule of D-98 with no redirect followed, and records on the connection whether the server honours the headers. It runs when a folder is bound, when the connection is tested (shown as "Files open in a browser"), and from a read whose pass is missing, older than 7 days or for an earlier address. A browser link is issued only after a pass.

  The check is recorded per host a link names, so in virtual-hosted style each bucket's server is checked apart, and the check's values are made of its nonce.

- ed557c0: Reading a file kept at the customer's storage on the app's server (#4315), behind the switch that is off. A connector may declare `process: { tasks, run }`: the app mints a proof with `audience: 'process'` and calls `processSourceItem`, and the platform runs the task as the connection and lands what it answers through the binding, once the item is judged inside the folder. Read links and `process` calls are capped per person (120 and 60 a minute, 600 and 300 an hour) and per install (6 000 and 3 000 an hour), answering `rate_limited`. A mint for a call another app or an agent makes for the person is refused, an MCP tool answer that carries a read proof is withheld from the agent, and a connector declaring `presign` without a secret to sign with, or `process` without a binding, is refused. The presign route refuses a proof minted for `process`.

### Patch Changes

- Updated dependencies [39f9424]
- Updated dependencies [6d2532f]
- Updated dependencies [741077c]
- Updated dependencies [96d17b4]
- Updated dependencies [0690cc7]
- Updated dependencies [78e829d]
- Updated dependencies [0a8ebea]
- Updated dependencies [af4c31f]
- Updated dependencies [ca17eeb]
- Updated dependencies [ed557c0]
- Updated dependencies [246ded4]
- Updated dependencies [1aea606]
  - @substrat-run/contracts@0.280.0
  - @substrat-run/vertical-auth@0.55.0
  - @substrat-run/model-providers@0.9.0
  - @substrat-run/kernel@0.289.0

## 0.288.0

### Minor Changes

- 924d807: #4395: an app that declares `substrat.client` serves the client its release holds at `GET /api/client.ts`, behind the sign-in `openapi.json` is behind, with an `ETag`. `docs.client` in `mountOperations`, `client` in `renderEntry`, and `substrat client --from <url> --out <file> [--check]` writes it without the app's source, reading the token from `SUBSTRAT_APP_TOKEN`.
- d61d865: An app can use the machine client the platform delivers as `substrat:machine` through `machineTokens({ config })`: `token(audience)` gets a `client_credentials` token for one of the team auth-server's machine APIs (`machineAudiences(issuer).scim` or `.management`). The secret is sent only to the recorded issuer's own token endpoint, read from its discovery document, and never through a redirect. An audience on another origin is refused before anything is sent. A token is kept until a minute before it expires, and neither the secret nor a token is logged or quoted in an error. `machineIssuerStandIn({ scopes })` stands in for the issuer in local development and tests.
- aa2728c: The model host asks decision models with `decide`: typed questions about a state, a probability per allowed answer, under the same guard, usage line and price as `run` (#4821). `scriptedDecisionBinding` answers from a script for tests, and model-providers knows Cloudflare's Clef models and their input-only price.
- 58ae1d0: Staff can read who holds which role in an app's scope and take back one named seat (#3721): `substrat scope seats <scopeId>` lists each seat with the holder its role records (`unrecorded` for a role stored before holders were recorded), and `substrat scope unseat <scopeId> --principal <id> --role <key>` prints the role's seats and takes back the one named, in the app's own deployment. It never takes the owner of record's seat in the owner's role, nor their last seat; a seat in a role stored `holder: 'system'` is taken only with `--system-held`; each take-back is audited as a member change (`take-back`). New staff-only routes: `GET /tenants/:tenantId/scopes/:scopeId/role-seats` and `POST …/role-seats/take-back`; on the app, `/internal/role-seats` and `/internal/role-seats/take-back` (an app pushed before them answers that it must be pushed again). The refusal of a system-held role whose seat predates recorded holders now names the two commands.
- cf532aa: A scope can list its own live connections, bound or not (#4828): `listOwnConnections({ controlPlaneUrl, tenantId, scopeId })` in `@substrat-run/vertical-host` answers each one's `connectionId`, `provider`, `label`, `createdAt` and whether it is `bound`, so an app can find a credential an earlier disconnect left and revoke it. It is the bindings read asked with `connections: true` (`ownConnectionSummary` in `@substrat-run/contracts`), on the same route and with the same refusals. It never answers the credential, a revoked connection, the tenant's connections or another scope's.

### Patch Changes

- Updated dependencies [a62439e]
- Updated dependencies [5fe70ba]
- Updated dependencies [75a34a0]
- Updated dependencies [defc3e5]
- Updated dependencies [aa2728c]
- Updated dependencies [fd57ead]
- Updated dependencies [58ae1d0]
- Updated dependencies [d0f05f9]
- Updated dependencies [cf532aa]
  - @substrat-run/contracts@0.279.0
  - @substrat-run/kernel@0.288.0
  - @substrat-run/model-providers@0.8.0

## 0.287.0

### Minor Changes

- 26fb7ea: D-83: a named environment's scope is seated as an environment's when its name is defined, on every serve and by `substrat scope provision` (no longer refused 409 for having no owner of record), so a clean-room environment's declared peers hold grants and a call from the same-named environment of a peer app is answered. Its peers are seated no further than the app's install holds them: `peerSeats` takes a cap (`peerSeatCapOf`), a peer status row carries the keys it holds (`held`), and the seat is a route of its own, `/internal/environment-seat`, which a host answers only when it can apply the cap (`appliesPeerCap`), so a deployment whose packages predate it is refused with nothing seated. The cap is stored in the scope and bounds what its peers hold, so the next seat takes back a key the install lost and gives back one it regained (`capPeerDeclarations`). A move into a facet and back carries the source's cap with the scope.
- e2a4ca1: MCP: a POST operation that only reads declares `mcp: { readOnly: true }` and is hinted read-only (#4710); `mcpClientOf(c)` gives `resolveStub` the client's name, version and protocol revision and a session id, which `initialize` now hands out as `Mcp-Session-Id` (#4736).
- 8b85ddc: `<sub-auth-gate>` in elements: shows the app to someone signed in, sends anyone else straight to sign in, and draws a screen only where a redirect cannot work (just signed out, signed in without a seat, a failed sign-in, the loop guard). `SessionState` gains a `no-access` phase, and `signInHref`/`switchUserHref` take a `prompt`. A failed sign-in now returns to the page it started on with `auth_error=<code>` (`LoginError` in oidc-rp). `workerDoor` takes `unbound: true`, which a door declaration may carry.
- 3a715b4: `transcribe()` passes a model's per-word timings through as optional `words` on each segment, bounded by `maxTranscriptionWords` (default 50 000); a model without word timings gives none.

### Patch Changes

- d8a2234: D-91: the platform's exits name the scope that calls (`x-substrat-egress-caller`, replacing whatever the app wrote), the uploader marks the egress gate binding `isolated` only for a release whose main module is a trusted platform host build, and the fence re-reads that build's state and asks the directory (`gatedCaller`) for the caller's app and kind before it passes a call or injects a credential: a revoked build is refused, an unknown one is inert. All behind `PLATFORM_HOST` and `GATED_FENCE`, off by default.
- a352869: D-90: the pure host's local broker (`createLocalVerticalBroker`) can hold a synchronous call one app makes to another as itself to the target's declared queries, as the router's `PEER_CALLS_QUERY_ONLY` and `substrat serve --peer-query-only` do. It is off by default (`holdToQueries`); a call made for a person is never held, and neither is a queued call, which only the platform places (`broker.placeQueued`): an app's own client has no way to say a call is queued, and a `queued` it passes is dropped. Whatever the switch says, `onAppCall` is told of each call made as the app and whether the target declares it a query, so a harness sees which calls the hold would refuse before turning it on. `SqliteScopeHost.servesQuery` says which operations are queries, and every transport refuses with one text, `peerCommandRefusedMessage` (contracts).
- d99e9f2: `syncConnections` (and `/internal/connections/sync`) takes an optional `connectionId`: only that binding is polled, and only its own last minute refuses the call, so a scope can sync one of two bindings of one provider. A connection that is not of the provider and bound to the scope answers 404 in the same words whatever it is.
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
- Updated dependencies [cb1182e]
- Updated dependencies [b629a68]
- Updated dependencies [692ecdb]
- Updated dependencies [8b85ddc]
- Updated dependencies [d99e9f2]
- Updated dependencies [a7ba5b2]
  - @substrat-run/contracts@0.278.0
  - @substrat-run/kernel@0.287.0
  - @substrat-run/vertical-auth@0.54.0

## 0.286.0

### Minor Changes

- eb6f8e6: vertical-auth: the bearer door records a presented bearer issued to the app's own client, with an expiry and no `act`, beside the subject it resolves to (`presentedPersonToken`, `OidcConfig.ownClient`), never on it (K-67, #4144).
  vertical-host: with the door's `storeCalls` answering `'person'`, a bearer caller's store call naming no `onBehalf` is made with that very token, for the router to verify; any other bearer stays the app's call (K-67, #4144).
- 97a2e42: vertical-host: `doorDeclarationOf` states a door module's options as JSON, each hook marked for the routes facet, and `readDoorDeclaration` reads it back for `bridgedDoorOptions` (25d A).
  model-emit: an entry whose scopes and routes all run as facets holds the door module's options as that data and imports no door module; it refuses a host module, whose `configureHost` is code; its declared hooks and roles now typecheck.
  cli: `substrat entry` has the app's own vertical-host make that data for such an entry.
  adapter-cloudflare: the scope supervisor reads its facet's exit to the egress gate by the platform's name alone (`SubstratFacetEgress`); the `egressEntrypoint` option, which let an app's entry name another export, is removed.
- 3e8f602: vertical-host: `operationSurfaceOf` states the declared operations, their MCP tools and the API document as JSON, and `mountOperations` and `mountMcp` mount from it wherever they take the operations (25d A).
  model-emit: an entry whose scopes and routes all run as facets holds the operations and the API document as that data, importing neither the model nor the document module.
  cli: `substrat entry` has the app's own vertical-host make that data for such an entry.
- f2939a1: vertical-host: `worldDeclarationOf` states a world module's cast as JSON with whether it has a `build`, `readWorldDeclaration` reads it back, and `routesWorldBuild` runs the `build` in the routes facet of the tenant being seated; `workerDoor` takes it as `worldBuild` (25d A).
  model-emit: an entry whose scopes and routes all run as facets holds the world as that data and imports no world module, so it imports none of the app's modules; `renderRoutesFacet` serves the world's `build`.
  cli: `substrat entry` has the app's own vertical-host make that data for such an entry, and the routes facet it packages carries the world module.
  adapter-cloudflare: the routes facet's `RoutesHooks` entrypoint serves `worldBuild`, over a world handed as `routesWorldTarget`.
- 590b84a: An app on the generated entry can be the target of an MCP chain (#4532): when its modules delegate to another app on the `mcp` channel, `workerDoor`'s new `mcpDelegations` option takes that app's call to `/api/mcp` for a person, only on the MCP endpoint, only as a person the app already knows, and capped to the declared keys. An entry that declares no such delegation is unchanged.
- 5d0a3e6: adapter-cloudflare: behind `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` (off by default), a scope's own alarm acts on nothing by itself unless the platform noted the scope as served here (`noteServedLocal`), and never as a copy, a carried-away store or a reaped one; work it refuses stays with the sweeper's pass (K-69).
  vertical-host: provision, seat and reconcile note the scope in its own storage beside the sweeper's roster (K-69).
- 33f1325: Staff can take back one per-entity grant from the control plane (#4586): `HostAdmin.revokeEntityGrant` on both hosts, `DELETE /tenants/:tenantId/scopes/:scopeId/entity-grants` (staff and the platform service only), and the staff client's `revokeEntityGrant`. On the shared control plane the revoke is made in the app's own deployment over `/internal/entity-grants/revoke`; an app built before it is refused `unavailable` until it is pushed again. A K-21 tombstone, idempotent, and audited as `revokeEntityGrant`, which the console's review queue and the dashboard's activity now show.
- 9605f74: A seeded preview's scope keeps the world build it began until it completes (`world_build` in `_substrat_meta`), so a seating whose answer was lost, or a push racing another's build, is refused (`WORLD_BUILD_RUNNING`, `WORLD_BUILD_FAILED`) rather than read as built. A completed build's close is tried again by the same instant, a named environment is never discarded for an open build, and a push with `keepWorld` closes one without building, keeping every record.

### Patch Changes

- f51e41b: `substrat preview create --keep-world` keeps a seeded preview's world as it stands when its build never recorded its end, and builds nothing. keepWorld keeps only what a build left: with no build left open the push is refused and nothing is seated, built or changed (a preview never seeded is not seeded by it), a fresh preview is built as any is, and a build left open with nobody seated is built under a key of its own. A deployment from before keepWorld, read only by its unknown-field refusal, is answered with the vertical-host release that takes it.
- f8706e1: An app's deployment now holds the platform's other scope doors to the tenant they were made for, as it does the revokes: a connection's grant (`/internal/connector-grant`) and revoke (`/internal/connector-revoke`), the schedule kill switch (`/internal/system-switch`) and the capability read (`/internal/capabilities`). A call naming a scope the deployment does not hold for that tenant, or one with no tenant on record yet, is refused with a 409 before anything is written or read. The tenant rides an optional body field (a query parameter on the read), so an app built before it drops it and answers as before, and a control plane built before it is answered as before.
- c5c3d70: An app's deployment now holds a platform revoke to the tenant it was made for. A revoke of a per-entity grant (`/internal/entity-grants/revoke`) or of a capability (`/internal/capabilities/revoke`) naming a scope the deployment does not hold for that tenant is refused with a 409 and revokes nothing, where it used to act on the control plane's word alone. The capability revoke's tenant rides the query (`?tenantId=`), so an app built before it still revokes, and a control plane built before it is answered as before.
- 4115155: A seeded preview whose sample world's build does not finish is discarded rather than left reading as built: the door answers `WORLD_BUILD_FAILED`, also for a build asked over people already seated, and the control plane suspends the preview so the next push starts from an empty one.
- Updated dependencies [eb6f8e6]
- Updated dependencies [0353743]
- Updated dependencies [db39f7e]
- Updated dependencies [823d9c7]
- Updated dependencies [52b7dda]
- Updated dependencies [b177de0]
- Updated dependencies [f51e41b]
- Updated dependencies [e5d8d49]
- Updated dependencies [91c16d6]
- Updated dependencies [7f75584]
- Updated dependencies [1edbb2a]
- Updated dependencies [33f1325]
- Updated dependencies [860a552]
- Updated dependencies [56792c3]
- Updated dependencies [9605f74]
- Updated dependencies [4115155]
  - @substrat-run/vertical-auth@0.53.0
  - @substrat-run/kernel@0.286.0
  - @substrat-run/contracts@0.277.0

## 0.285.0

### Patch Changes

- Updated dependencies [a67af49]
- Updated dependencies [27e0ee9]
  - @substrat-run/contracts@0.276.0
  - @substrat-run/kernel@0.285.0

## 0.284.0

### Minor Changes

- 8a13764: The MCP endpoint speaks protocol revisions `2025-11-25` and `2026-07-28`, and asks a caller to sign in before it judges the version. The invocation line names the version, method and error code of an MCP request.

### Patch Changes

- c8375c3: A preview acts as the app's service accounts: each push gives it the ones production recorded, and one the pushed version adds is made for the preview. Before, every route that acts as a service account answered 503 on a preview. The app's production version must run this release first.
- ead517d: A reconcile tells an app's `onProvision` hook which kind of scope it runs for: the scope's type, and a child's parent. Before, only the first provision did, so a hook that seats roles by scope type seated the home scope's on a child, was refused, and the child never finished provisioning.
- f20b754: An app whose sign-in is not configured no longer tells a visitor which setting is missing or which issuer was refused (#3462): it answers one neutral sentence (`SIGN_IN_UNAVAILABLE_DETAIL`, new in contracts) and logs the reason. `substrat serve` recognises the new answer.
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
  - @substrat-run/model-providers@0.7.0

## 0.283.1

### Patch Changes

- 6e8969b: Routine dependency updates (`@babel/parser`, `@awesome.me/webawesome` 3.16, `ai` 7.1.15).
- Updated dependencies [bdae967]
  - @substrat-run/vertical-auth@0.52.0

## 0.283.0

### Patch Changes

- @substrat-run/kernel@0.283.0

## 0.282.0

### Patch Changes

- Updated dependencies [9c5d997]
  - @substrat-run/contracts@0.274.0
  - @substrat-run/kernel@0.282.0

## 0.281.0

### Patch Changes

- Updated dependencies [1b1c0b2]
  - @substrat-run/kernel@0.281.0

## 0.280.0

### Patch Changes

- Updated dependencies [c6125f0]
  - @substrat-run/contracts@0.273.0
  - @substrat-run/kernel@0.280.0

## 0.279.0

### Minor Changes

- 3bf4efa: `workerDoor` refuses a session its issuer has ended, at no extra call for each request.

### Patch Changes

- Updated dependencies [3bf4efa]
  - @substrat-run/vertical-auth@0.51.0
  - @substrat-run/kernel@0.279.0

## 0.278.0

### Patch Changes

- Updated dependencies [c580b71]
  - @substrat-run/contracts@0.272.0
  - @substrat-run/kernel@0.278.0

## 0.277.0

### Patch Changes

- Updated dependencies [79e4d4a]
- Updated dependencies [ca03b79]
  - @substrat-run/kernel@0.277.0
  - @substrat-run/contracts@0.271.0

## 0.276.0

### Patch Changes

- Updated dependencies [63567b2]
- Updated dependencies [da1c432]
- Updated dependencies [1c1f8b2]
  - @substrat-run/contracts@0.270.0
  - @substrat-run/kernel@0.276.0

## 0.275.0

### Patch Changes

- Updated dependencies [4e16fa6]
- Updated dependencies [98bd6ec]
- Updated dependencies [3000ec6]
  - @substrat-run/contracts@0.269.0
  - @substrat-run/kernel@0.275.0

## 0.274.0

### Minor Changes

- 10a7313: An install whose use of a contract acts as the person holds the offer's keys only for a person, never as itself (D-89 part C). Its contract binding names the contracts its running version uses so (`person`). The offering install marks each one beside its bound marker (`bound-person:`) and seats none of their keys for the app. Neither scope host's door admits the app to those operations on its own call or a delivery, and the checker and the peer status read do not count the keys as the app's. A person's call through the install still reaches them. An app that takes its people from another app may now offer contracts too: its door takes its master's call through an offer, with the keys passed on as `bound`, and `devPeople` does the same locally.
- 14fcab4: An install whose use of a contract acts as the person may read for that person with the keys the contract's offer opens. `offerDelegations` and `personUsesOf` derive both halves, the generated entry hands the door every module's `offers`, and the version flow serves them to the dashboard, which grants the team auth-server's exchange only to such a bound install (D-89). Such a call writes only when one owner holds both apps (D-96). A push is refused when the offers naming one contract open more keys together than a delegation can carry.

### Patch Changes

- bb4d9bb: A vertical's worker starts with less on the heap (Cloudflare refuses a Worker whose startup costs too much, validation 10021). The host's API reference no longer ships its 4.75 MB renderer as source text in every worker: it is packed (gzip, base64) in a module loaded on the first request for the page, and the page serves the same script. Contracts declares `sideEffects: false` and marks its top-level schema initializers `/* @__PURE__ */` after `tsc`, so a bundler drops the schemas and modules a worker reads nothing of.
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

- 51beb9f: A connector call that fails because the platform refused its request says so, instead of reporting the provider's 403, and a failed check of a typed credential no longer blames the provider.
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
- Updated dependencies [5e96143]
- Updated dependencies [30a9eb0]
- Updated dependencies [345574d]
- Updated dependencies [345574d]
  - @substrat-run/contracts@0.266.0
  - @substrat-run/vertical-auth@0.50.0
  - @substrat-run/kernel@0.272.0

## 0.271.0

### Minor Changes

- 3792ee8: A delegation may name a contract the app offers instead of an app (`{ contract, permissions, channels: ['peer'] }`, D-89): whichever install a tenant binds to the app for that contract may act for a person there with those keys, and no other. The door hands the keys on as `bound`, and both scope hosts count them only once they find the calling install bound for the contract (`delegationThroughBindings`); the dashboard delivers the grant to each bound install (`GET /tenants/:t/scopes/:s/contract-bindings-to`), and `PERMISSIONS.md` names the row by its contract.

### Patch Changes

- d5b3442: Authorize direct peer writes for a person under D-96 using the plugin's people binding in the K-72 read model. Person calls read only KV and a separate 10-second isolate cache. A rebind takes effect after KV propagation and at most another 10 seconds of isolate caching. The publisher seeds routes for peer delegations and marked people bindings. A missing KV route answers unavailable for 10 seconds per isolate and peer key, with one background publication request per window. The router carries the write facts in the signed peer invocation body, including in signed-only mode. The local serve broker marks calls from the served people master.

  Deploy the publisher and complete the K-63 people-binding backfill before deploying the router's KV-only person path. Verify that the routes and write facts are published before rebuilding a dependent that relies on them. Run `POST /people-bindings/backfill` as a dry run first, then apply it with `dryRun: false` while `PEOPLE_BINDING_BACKFILL=on`. Follow `nextCursor` for each pass and have tenants choose a master for any undecided installs that need direct writes.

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

- c29549e: The delivery broker's shadow recorder is deleted, with its comparison: `ShadowRecorder`, `compareDeliveries`, `witnessQueries`, `comparisonSince`, the `shadow` delivery mode, `/internal/delivery-comparison` (`DELIVERY_COMPARISON_PATH`) and the control plane's `/delivery-broker/comparison` are gone. A scope hands an event to its broker only where its mode owes it the lake or the relay, so a live scope owing neither hands off its intents alone. A control plane from before that still says shadow is read as off. The recorder's tables stay, unread, and their rows are pruned.
- 72945ae: D-90: a synchronous call one app makes into another as itself is written with the calling app (`peerCaller`) and whether the target declares the operation a query (`peerQuery`), and a staff read, `GET /observability/peer-calls`, names the deployed apps whose calls the query-only switch would refuse. A call placed from a queue, by the control plane or by the router for a named environment, is marked for the target's line (`PEER_CALL_PLACED_HEADER`, handed on beside a signed call's envelope) and counted apart.
- 4a254e8: An app's routes in a routes facet reach the rest of the platform's door (`child`, `attachments`, `storeCall`, `peerAs`, the service accounts, the invite desk, `grantDeclaredShape`) through the door handle, and the door's hooks run in the routes facet (`routesDoorHooks`, `routesFacetHooks`, `defineRoutesHooks`, `loadRoutesFacetHooks`); called by nothing yet.
- 9a80216: An app's routes in a loaded isolate, its door (Track B, RFC §6.4): vertical-host's `routesFacetDispatch`, `RoutesDoorCalls` and `pinnedNodeFor` on the new `./routes-door` subpath, and `routesThrough` and `routesFacetApp` on `./routes-facet`; the adapter's door handle `defineRoutesDoor`, which `loadRoutesFacet` now binds as `SUBSTRAT_DOOR`. Nothing calls them yet.
- ffc1fae: An app beside supervised scopes may run its own routes in their facet with `substrat.entry.routesFacet: true`, off by default: the generated entry imports no routes module, serves its door to the routes through handles pinned to the tenant, and runs the door module's hooks in the facet (`renderRoutesFacet`, `bridgedDoorOptions`, `localRoutesFacet`). `substrat push` packs the routes facet only for a platform that says it ships one, `--check` refuses it, and `substrat serve` binds it.
- 5b6b6a7: Track B: the platform can register, read, withdraw and roll back a move of one existing scope into a facet on a deployed app, behind `SCOPE_FACET_MOVE_APPS` (unset everywhere); each staff move is written to the admin log.
- 186bf65: A supervised scope can hold the control plane's export, restore, rewind, redaction and delete to its own check of the control plane's version 2 signature, arguments included, behind `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM`, off by default (#3466). The platform entry now hands the control plane's verified call envelope and signature on to the app's door. A held restore's dump travels once, in the signed body.
- dc88b71: Breaking: `requestConnectUrl`, `mintConnectLink`, `revokeConnectLink`, `upsertConnection`, `bindConnection` and `unbindConnection` are removed, and `mailInAddress` only reads. Ask by writing from your operation instead (`requestConnect`, `requestConnectLink`, `requestConnectLinkRevoke`, `requestConnectCredential`, `requestConnectionBind`, `requestConnectionUnbind`, `requestMailInAddressChange` in `@substrat-run/kernel`). `listBindings`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress` stay and no longer take `platformSecret`.

### Patch Changes

- d561e17: A release whose scopes are supervised may carry its routes as a routes facet: behind the control plane's own `routesFacets` switch, off by default, the uploader puts the platform's routes module in front of the app's entry, which hands each routed request to the routes facet with the tenant pinned before any of the app's code runs (`platformRoutesFacetDecision`, `registerRoutesDoor`, `routesFacetHooksFrom`, contracts' `./routes-dispatch`). The door's own paths (`ROUTES_DOOR_PATHS`) never reach the routes, and a request handed on keeps the platform's records of it.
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

- e36b63b: A queued call from another app may start a process in its target (K-81, proposed, amending K-77; D-90 step 3). The process runs each step as the calling app, with its start key checked again before every step, so a revoked grant stops it at the next one. A synchronous call, or a call asking who a person is, is refused. The door answers the run beside the result, and `POST /internal/vertical-run-status` reads it for that app alone. The control plane's drain keeps a call that started a process pending, follows the run each pass and settles the intent when the run ends.

### Patch Changes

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

## 0.268.0

### Patch Changes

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

### Patch Changes

- Updated dependencies [c721713]
- Updated dependencies [edaa457]
- Updated dependencies [864118e]
- Updated dependencies [8597299]
- Updated dependencies [ba7cf2d]
  - @substrat-run/kernel@0.266.0
  - @substrat-run/contracts@0.260.0

## 0.265.0

### Minor Changes

- a60d8bf: A copy of another app's entity hears of every loss (K-75, #4511): a module's `withheld` handler is told of each withheld event of a type it imports, and every page of a list that declares `position: true` carries each row's newest number (`rowSequences`, `rowSequencesOf`).
- 0cc25c6: An MCP tool call to an operation declared to wait waits for the process it starts, as its route does, and answers `{ outcome: 'done', result, run }` or `{ outcome: 'accepted', handle, result }`. Beside such tools the endpoint lists `run_status`, which reads a run by that handle.
- e43f657: A call made for a person between two apps one owner holds may write in the app that owns its people (D-96): the directory reads both apps' owners from the registry, the peer read model carries the answer, the router marks such a call (`PEER_CALL_OWNER_HEADER`), and `workerDoor({ delegations })` holds the call to reads only without that mark.

### Patch Changes

- Updated dependencies [cd1a6f4]
- Updated dependencies [a60d8bf]
- Updated dependencies [6ef7c6c]
- Updated dependencies [2969d4f]
- Updated dependencies [e43f657]
  - @substrat-run/kernel@0.265.0
  - @substrat-run/contracts@0.259.0

## 0.264.0

### Minor Changes

- 6b4d98f: `serveNode(app, options)` from `@substrat-run/vertical-host/node` serves an app from node and completes the signal socket's upgrade on `GET /api/reads`; `readSignalsOn(process.env)` reads `SUBSTRAT_READ_SIGNALS`. Off by default; one process only.
- 142f702: Open sign-up can be narrowed to whom an app's own operation admits (`substrat.entry.signUp.admits`, #4578): the door runs it as the newcomer before the record, and a refusal admits nobody. The CLI refuses a model-emit that would drop it.

### Patch Changes

- 72e41d4: A vertical's service accounts are minted and seated only in the roles the scope's type has, so a scope whose type lacks one of them now provisions and reconciles instead of failing every time. A host answers the question with `scopeTypeHasRole`.
- Updated dependencies [a5f5d90]
- Updated dependencies [96b2ad3]
- Updated dependencies [1d8617a]
  - @substrat-run/kernel@0.264.0
  - @substrat-run/contracts@0.258.0

## 0.263.0

### Minor Changes

- 6589d68: An operation can declare `waits: { job }` (D-90): its route waits for the process it starts and answers 200 with its result and the run's final status, or 202 with the run's status address `GET /api/runs/{runId}`, which the person who started it, or one holding the job's start key on the entity it holds, reads.
- 882e9e1: A page may open a signal socket at `GET /api/reads` and name the reads it shows; the scope object tells it which one to ask for again after a commit, and how far it may trust the socket for each (#4361 row 6). Behind `SUBSTRAT_READ_SIGNALS`, off unless set to `on`; with it off the socket answers `501` and the page polls as before. A refused read in a batch now carries a token.

### Patch Changes

- 3e69f72: A scope whose whole batch of events the lake refused now ships the events behind them, and an event too large for one request is refused and counted instead of stopping its scope. The refused events stay in the outbox, unstamped. `readUndrainedEvents` takes an optional `offset` and says where it started.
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

### Patch Changes

- Updated dependencies [aeb700e]
- Updated dependencies [dc3b321]
- Updated dependencies [8be7d9e]
- Updated dependencies [244f40a]
- Updated dependencies [244f40a]
  - @substrat-run/kernel@0.262.0
  - @substrat-run/vertical-auth@0.49.0
  - @substrat-run/contracts@0.256.0

## 0.261.0

### Minor Changes

- b2e6275: A named environment's connector calls can be answered from its recordings instead of the provider (D-93): `substrat environment effects <name> recorded-connections`. Nothing is sent, and a request with no recorded answer is refused. Off until the control plane switches it on.
- 3b74595: A paged list may declare `position: true`: its first page also says where the scope's event stream stood, so another app can start a copy from the list and read the events on from there (K-75).
- 975c855: An app that owns its people can take a call another app makes for one of them (D-96). `workerDoor` takes `delegations`, and `substrat entry` writes it for an app whose modules delegate to another app on the `peer` channel; that app must be in `substrat.calls` and admitted in `peers`. The person is who the receiving app's own directory knows, and the call can only read: `getScope`'s `delegation.readOnly` makes both hosts refuse and roll back an operation that changed a row.
- 2224604: D-96: a peer call may name the scope it means (`scopeId` on `peerClient(...).invoke` and `door.peerAs`): an install of the target app in the caller's tenant, or a child scope under one. It reaches that scope or is refused with `not_found`, never another one. A caller bound to one install may name that install and the scopes under it.
- b18c31a: An operation that only reads can say `query: true`, as one served by `GET` already does by its method. Behind a router switch that is off by default, another app's synchronous call made as that app may reach only such an operation, and a write in another app is queued (D-90).

### Patch Changes

- dedb9ef: Storing a connection of its own on a named environment now reaches the environment's scope. An app that keeps an owner record has none for an environment, so the delivery was refused and the scope kept sealing to production's key. An install without an owner record is refused as before. Update the app's packages and push the environment again to receive it.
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

## 0.260.0

### Minor Changes

- f633fe3: Many declared reads in one request: `ScopeStub.readTogether`, and `POST /api/reads` for an app that mounts its operations with `reads: true`. The request's log line names each read and how it ended.
- a325431: A connector field that declares `injectAs` is never handed to the app's code, in any call, a typed credential's trial included. A field without it still is, and the install review says that the app sees it. `injectsConnectionCalls` is accepted and has no effect. `callConnectionFor` no longer takes the role, and `connectCredentialDrainHandler` takes the host and the actor, so a credential that was stored is never reported to the app as refused.
- 80065ec: A contract binding now admits the install it binds. The directory records the contracts a binding was made for on its peer-binding row (`contracts`, read back by `peerBinding`), and `HostAdmin.contractBindingsTo` reads the live bindings to an install. Every reconcile and provision carries that list, an empty one included, and the install's deployment converges its bound markers on it (`applyContractBindings`): a marker for each listed install, every other tombstoned, each bound contract's offered keys seated for the calling app. `/internal/provision` and `/internal/reconcile` take `contractBindings` and answer what they did. The contract-bindings route writes the contracts onto a row already held to the same install, and it and a move on the peers panel reconcile the installs they touch at once, answering `seated` per binding. An install's receipt keeps the list its reconcile delivered (`Scope.boundShapes.contracts`, compared with the new `HostAdmin.contractBindingTargets`), so the sweep reconciles one whose bindings moved while it could not be told. `setPeerBinding` with an empty `contracts` records none, and picking an install on the peers panel binds the contracts the app uses and that install offers. `peerGrantsStatus` counts a bound contract's keys. The retire guard and the push check read the install a row names and the contracts it carries. A use is bound to one install: picking another app's install on the panel takes the contracts it offers off the row that held them, and `contract-bindings` refuses (`binding_held`) a contract another install already holds. `setPeerBinding` takes `keepHeld`, which refuses (`conflict`) to move a row that names another install, in the write's own transaction; the contract-bindings route passes it, so two binds at once keep the first.
- b5437b5: The cost ledger records both Durable Objects of a scope in an app that runs both scope classes, so a scope served from a facet is billed for all it uses. The app names both at `/internal/scope-object-id`, `VerticalClient.scopeObjectId` is now `scopeObjectIds`, and a scope recorded before its app ran the second class is asked again once the bill shows an object of it that belongs to nobody. Nothing changes for an app with one scope class.

### Patch Changes

- 8c78b04: - `substrat dev` and `substrat serve` refuse a call to a host `substrat.outbound` does not declare, as the platform does; `--any-outbound` sends it for that run.
  - `contracts` exports `undeclaredOutboundRefusal` and `EGRESS_HEADER`, the refusal a local run answers with.
  - The local connector hold answers with the shared refusal; nothing changes in what it says.
- 21ae836: Opening a connection's scope or attachments, its sealing keys, a rotation and a revoke can name the connection's tenant, and the platform's callers do. The hosted directory refuses a call that names another tenant (K-68).
- ee65aed: The router always asks the scope a store call names whether the call's proof is live, and always admits an active child of the dispatched scope (K-64, #2996, #2995). Its settings `STORE_PROOF_CONFIRM` and `CHILD_STORE_CALLS` are gone, and with them `STORE_PROOF_CONFIRM_SETTING` and `storeProofConfirmOn` in `@substrat-run/contracts`. An app built on a `@substrat-run/vertical-host` older than 0.251.0 cannot answer the ask, so its store calls are refused until it is pushed again.
- a6510fd: An app's own connector that declares `sweepConnection` is now called once per connection on every sweep, whoever runs it, where that used to need each connection swept from its own alarm. `VerticalConnectorDeps.connectionSweep` is gone. An install on an earlier major, and a connection a named environment owns, are still swept one binding at a time through their own version.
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

- be34991: A connector that declares `injectsConnectionCalls` holds no credential in its probe or its whole-connection sweep either: the platform injects it for the one connection the call is made for.
- 49ca6ab: `workerDoor` reaches a child scope: `door.child(c, childScopeId)` is the signed-in person's stub on a child of the routed scope, and `door.storeCall` takes `child` to mint and call in that child (#2995, K-64).
- e326f84: `@substrat/studio.builder@1` (D-94): an app says whether a person signed in at its issuer may build in the studio for a scope. An app offers the contract in its model; the offer's keys are seated for the offering module's system principal, and only for a contract the platform calls (`PLATFORM_CALLED_CONTRACTS`). The deployment answers the platform at `/internal/platform-contract` (`answerPlatformContractLocal` on both hosts); the control plane asks at `/internal/builder/studio-builder` (`ControlPlaneClient.studioBuilder`), and the studio keeps an answer at most 300 seconds. All behind `STUDIO_TENANT_SIGN_IN`, set in no environment.

### Patch Changes

- Updated dependencies [be34991]
- Updated dependencies [6791e31]
- Updated dependencies [eb0693a]
- Updated dependencies [3c42929]
- Updated dependencies [6ce4608]
- Updated dependencies [16bd071]
- Updated dependencies [e326f84]
  - @substrat-run/contracts@0.253.0
  - @substrat-run/kernel@0.259.0

## 0.258.0

### Patch Changes

- b423028: Resending or discarding a broker dead letter works on a hosted app: the door calls the broker's method on its stub (K-74, #3474).
- bc9631f: The relay door (`/internal/broker-relay`) reaches the delivery broker the platform supplies, as the other broker doors do, instead of answering 404 (K-74).
- Updated dependencies [d6cd8c2]
- Updated dependencies [586b68e]
- Updated dependencies [9b4fb38]
- Updated dependencies [95ead02]
- Updated dependencies [6c06d47]
- Updated dependencies [5b27b96]
  - @substrat-run/kernel@0.258.0
  - @substrat-run/contracts@0.252.0

## 0.257.0

### Patch Changes

- Updated dependencies [f44afc9]
- Updated dependencies [89b0727]
- Updated dependencies [22ca6c0]
- Updated dependencies [00afcf5]
- Updated dependencies [cb9640e]
  - @substrat-run/contracts@0.251.0
  - @substrat-run/kernel@0.257.0

## 0.256.0

### Patch Changes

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
- 598be9e: The platform drain reads a scope's pending intents in bounded pages (#4183): `ScopeHost.listPlatformRequestPage`, `readPendingPlatformRequestPage`, a paged answer on the vertical's pending route, and `VerticalClient.listPlatformRequestPage`, which reads an older deployment's whole list as one page.
  A row's stored bytes (`PLATFORM_REQUEST_ROW_BYTES_SQL`, which the page bound and the broker-live budget share) now count every column, its id, status, attempts and instants included, since a restored row carries them as stored.
- fafebb0: One pending platform intent by id (`ScopeHost.getPendingPlatformRequest`, `readPendingPlatformRequest`, `id=` on the vertical's pending route, `VerticalClient.getPendingPlatformRequest`). The connect doors read the request they redeem this way instead of the scope's whole pending list; an older deployment's whole list is searched as before.

### Patch Changes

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
  - @substrat-run/vertical-auth@0.48.0

## 0.254.0

### Patch Changes

- Updated dependencies [e10c654]
- Updated dependencies [2fd5b6f]
  - @substrat-run/kernel@0.254.0
  - @substrat-run/contracts@0.248.0

## 0.253.0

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

### Patch Changes

- Updated dependencies [5054c19]
- Updated dependencies [353ad2b]
  - @substrat-run/contracts@0.245.0
  - @substrat-run/kernel@0.252.0

## 0.251.0

### Minor Changes

- 88eafb3: A pasted connection credential is typed into a form the platform owns, so the app never holds it (#3374 decision (b), the write-only door, #3476). An operation calls `requestConnectCredential(ctx, { provider, fields })` from `@substrat-run/kernel` after its own check, and its worker sends the browser to `connectCredentialUrl` (re-exported from `@substrat-run/vertical-host`). The control plane's form probes and seals what the person types with the upsert relay's own core and answers with `connection.credential-stored` or `connection.credential-refused`. It runs behind a switch that is off by default (`CONNECT_CREDENTIAL_FORM=on`); off, the form stores nothing and each request is refused with its event. `openConnectCredentialForm`, `submitConnectCredentialForm` and `connectCredentialDrainHandler` are the control-plane-api half. vertical-host's `upsertConnection` deprecation note names the replacement.
- 4cf9780: A master's `/api/mcp` can list `apps_search` and `apps_call` for the person's other apps, called over the internal MCP line with a token made for each app as the person (`mcp.apps`, off unless given); `personToken` in `@substrat-run/vertical-auth/delegate` makes that token.
- f650b58: Calls as the person between a team's apps, over MCP (#3360, one-model §5.6). A delegation grant may name the person's own keys (`permissions: 'own'`, `OWN_KEYS`) instead of a key list: the call may do whatever the person holds in the host, and a tool with no single leading key stays refused to it on the MCP endpoint, as to every delegation. The form reaches the MCP channel only; a peer call carries a key list. New, behind the issuer's `MCP_PERSON_EXCHANGE` setting (off by default) and the dev issuer's `personExchange` option: an app trades a person's bearer at its own MCP endpoint for a five-minute token to another app's MCP endpoint, where that app delegates to it on both the `mcp` and the `peer` channel. The token carries the MCP client the person was using, so the host holds the call to that client's policy (`AuthSubject.client`) and its history names it (`delegationStamp.client`). Kernel: `ScopeDelegation` gains `ownKeys` and `client`.
- 9ea4990: The router can confirm a store call's proof with the scope it routes to before it signs the call (B5): `confirmStoreProof` in the kernel, `storeProofConfirmLocal` on both scope hosts, `/internal/store-proof-confirm` in vertical-host, the path admitted for the router's signature, and the router's `STORE_PROOF_CONFIRM` setting, off by default. The egress worker passes the dispatch's deployment to the router with each store call.

### Patch Changes

- ec0b09a: A manifest's `delegations` may give an acting app the person's own keys, `permissions: 'own'` (#3360), in place of a key list. It names `mcp`. Every module naming one actor declares the same form, and `own` beside a list is refused. The registry carries it to `substrat push`, the push boundary and the dashboard's delivery, which hands it to the team auth-server as the grant form #3360 added. `PERMISSIONS.md` renders it, the promote diff itemises a move onto it as a widening (`ownKeys`, `listed`), and the bump classifier ranks that move minor and flagged, and a move off it major. The peer door (vertical-host's worker door, the dev issuer's people) takes a declaration of either form and caps nothing by `own`, which never reaches it.
- Updated dependencies [88eafb3]
- Updated dependencies [7c6b266]
- Updated dependencies [8d25208]
- Updated dependencies [ec0b09a]
- Updated dependencies [4cf9780]
- Updated dependencies [7740fd7]
- Updated dependencies [f650b58]
- Updated dependencies [a397e9c]
- Updated dependencies [5b732ab]
- Updated dependencies [9ea4990]
  - @substrat-run/contracts@0.244.0
  - @substrat-run/kernel@0.251.0
  - @substrat-run/vertical-auth@0.47.0

## 0.250.0

### Minor Changes

- 9b11546: K-67, off by default: a generated entry's store call from a route of the app's own can be the signed-in person's without route code asking. `workerDoor` takes `storeCalls(env)`, which decides who a `door.storeCall` naming no `onBehalf` is for (`'person'` obtains the session's token as `onBehalf: 'session'` does, and keeps sessions' refresh tokens), and `onBehalf: 'app'` makes the app's call regardless. `renderEntry` (and `substrat entry`) writes it for an app declaring scope stores and routes, read from `SUBSTRAT_STORE_CALL_PERSON`, which the uploader binds only for the apps the control plane's `VERTICAL_STORE_CALL_PERSON` names (exact app IDs, none by default, never fleet-wide). `oidcRpAuthProvider` takes `keepRefreshTokens: false`: with a refresh store, nothing new is asked for or kept and logout still deletes a kept row; `sessionToken` answers `reauth` for a session that keeps no refresh token before it asks the issuer anything.

### Patch Changes

- Updated dependencies [64e5134]
- Updated dependencies [feaa989]
- Updated dependencies [9b11546]
  - @substrat-run/contracts@0.243.0
  - @substrat-run/kernel@0.250.0
  - @substrat-run/vertical-auth@0.46.0

## 0.249.0

### Patch Changes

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

- ae00aed: A relay between two environments' brokers (D-83, #3530; K-74). Behind a router switch that is off by default (`ENVIRONMENT_BROKER_RELAY=on`), a named environment's broker relays to the broker of its pair, the environment the same rule as its peer call resolves, dispatched as no install, and the relay envelope names the pair's environment (`relayEnvelope.target.environment`, new and optional), which vertical-host's relay door hands to that environment's broker (`deliveryBroker(env, tenant, environment)`). Production's relays are unchanged and name no environment. A scope supervisor refuses a relay naming an environment. The router's dispatch decision gains `targetEnvironment`. Off, an environment's relay is refused as before.
- fa4b20b: A scope type may name the role its owner is seated in (`ownerRole` on a scope type declaration, one of the type's own roles). Provisioning and the owner hand-over seat that role on a scope of the type, and `ownerRoleKey` stays the role for a type that names none. The registry carries it only when declared, so no permission digest moves; the permission diff, `PERMISSIONS.md` and the bump classifier show a change to it.
- bdb5e58: `door.storeCall` takes `onBehalf: 'session'` (K-67): the door obtains the signed-in person's own live token itself, with the session's kept refresh token (`refreshTokens: true`), through vertical-auth's new `sessionToken`, before anything is minted.

### Patch Changes

- ee5c6c5: A mailed connect link is asked for by writing (K-58 step 6, #3374 decision (b)). An operation calls `requestConnectLink(ctx, { provider, to, subject, message })` from `@substrat-run/kernel` after its own check, and the platform mints the link and mails it through its own sender, so the link's URL never reaches the app; it answers with `connect-link.sent` (the link's id and expiry) or `connect-link.send-refused`. The control plane runs it behind a switch that is off by default (`CONNECT_LINK_SEND=on`); off, each request is refused with its event. `mintConnectLinkUrl` and `connectLinkUrlOf` are the mint core the relay and the new handler (`connectLinkSendHandler`) share. vertical-host's `mintConnectLink` and `listConnectLinks` deprecation notes name the replacement.
- 031cf44: Refusals and log lines from the app host, the router and the egress hop say app instead of vertical, and a namespaced connector instead of a vertical-defined one (D-75).
- Updated dependencies [ee5c6c5]
- Updated dependencies [56ec35d]
- Updated dependencies [9a7a916]
- Updated dependencies [14c8946]
- Updated dependencies [ae00aed]
- Updated dependencies [eaebbfa]
- Updated dependencies [647fe27]
- Updated dependencies [e26800e]
- Updated dependencies [fa4b20b]
- Updated dependencies [bdb5e58]
- Updated dependencies [a960fd0]
- Updated dependencies [0f46b43]
  - @substrat-run/contracts@0.241.0
  - @substrat-run/kernel@0.248.0
  - @substrat-run/vertical-auth@0.45.0

## 0.247.0

### Minor Changes

- 46f1028: A vertical-defined connector can hold no credential on its scoped calls (Track D): `injectedConnector` in `@substrat-run/vertical-host/connectors` declares `credential: 'injected'`, and `bind`, `sweep` and `dispatch` get a context without `secret`. The declaration refuses one whose secret field lacks `injectAs`, and the platform sends those calls no secret (`callConnectionFor`). The probe and a whole-connection sweep keep the credential, since they serve no scope. Connectors defined as before are unchanged.
- fe741d0: Each install can close an app's open sign-up for itself (#3378). `substrat.entry.signUp.setting` names a setting the provision module's `envSpec` declares, and not a secret. The door reads that install's resolved value and lets a newcomer in only when it is `open` or has no value. `closed`, or any other value, keeps them out, so a mistyped value never opens sign-up. With no `setting`, sign-up is open on every install, as before. `workerDoor`'s `signUp` takes `setting`. `renderEntry` renders it. `substrat entry` refuses a setting the `envSpec` does not declare, or declares secret, and refuses a pinned model-emit that does not render the setting.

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

- f23ca92: A scope-store call can be made for the signed-in person (K-67). Host code passes the person's access token as `onBehalf` (`getScopeStore`'s options, or `door.storeCall`); the router verifies it against the issuer the platform records for the app, signs a pseudonymous person on the store envelope's version 2 and strips the token, or refuses with `substrat.person_refused`. No issuer is recorded for any app by default, so a call with a token is refused and every other call is made as the app, as before. A host with no router in front of its store refuses a token, and a direct binding hands the driver the actor `app`. `@substrat-run/contracts/store-actor` adds `storePersonActor` and `storeSessionActorVerdict`, the rule a driver ties a session to its actor by.

### Patch Changes

- Updated dependencies [902ac00]
- Updated dependencies [1fd6619]
- Updated dependencies [4b6ae3d]
- Updated dependencies [f23ca92]
- Updated dependencies [9c141a5]
- Updated dependencies [01b36d3]
  - @substrat-run/contracts@0.239.0
  - @substrat-run/kernel@0.246.0
  - @substrat-run/vertical-auth@0.44.0

## 0.245.0

### Minor Changes

- 79bc39d: The person contract gains a profile question (K-63): a dependent's door asks the master what a person it let in is called, keeps the name as the platform's profile copy beside their login rows, and removes it when the master erases the person, counting it on the erasure's receipt (`profiles`). Declared with `substrat.entry.people.profile`.
- bfd7658: RFC wire-signing Q5: the streamed attachment upload is signed with a stream marker (`substrat-wire-stream/1:<length>:<sha256 of the metadata header>`) that the platform entry verifies without reading the body, and the control plane checks the stored sha256 against the one it hashed while sending, removing a mismatched attachment through the new `POST /internal/connector-attachment-discard` and recording an ops failure. `WIRE_UNSIGNED_ROUTES` is now empty, and the readiness report blocks `signed-only` on every script whose entry cannot verify a marker (`streamMarker` on the capability record).

### Patch Changes

- 679a1a1: A vertical-defined connector's failed answer carries its HTTP status and who refused; behind `VERTICAL_CONNECTOR_FAILURE_FACTS` (off by default) the control plane settles a routed event by that status, and never takes the vertical's word that the platform refused.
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
  - @substrat-run/vertical-auth@0.43.0

## 0.244.0

### Minor Changes

- dbb7b4f: A supervised scope's supervisor can check a peer call's router-signed envelope itself before its facet runs it (`admitSignedPeer`), behind `SUBSTRAT_SUPERVISOR_SIGNED_PEER`, off by default: the peer door hands the envelope on beside the call (`verticalInvokeLocal`'s `signedPeer`), and the facet runs the signed operation and input.

### Patch Changes

- Updated dependencies [df6a191]
- Updated dependencies [dbb7b4f]
  - @substrat-run/contracts@0.237.0
  - @substrat-run/kernel@0.244.0

## 0.243.0

### Minor Changes

- e15f2ae: The MCP surface says more about how its tools are used. `mountOperations`' `mcp.instructions` (and `mcp.code.instructions`) answers the handshake with the server's instructions, text or a per-request function, omitted when absent. An operation's `mcp: { destructive, idempotent }` hints what a write does that its method cannot say, so a `POST` that archives is marked destructive and the client decides whether to confirm it; `defineOperations` refuses one on a `GET` and `destructive: false` on a `DELETE`. A derived operation route now reads a field declared as an array from a repeated query parameter, as `mountRoutes` does (`?keys=a&keys=b` is `['a', 'b']`). The dev issuer registers clients dynamically (RFC 7591), serves RFC 8414 metadata and mints an access token for the `resource` a client names (RFC 8707), so an MCP client signs in to a vertical's local `/api/mcp` with the picker.

### Patch Changes

- Updated dependencies [a32f2d7]
- Updated dependencies [e15f2ae]
  - @substrat-run/kernel@0.243.0
  - @substrat-run/contracts@0.236.0

## 0.242.0

### Minor Changes

- 15dcae9: `devConnectorProfiles` in `@substrat-run/adapter-sqlite` answers a local run's connector calls from a recording selected per call, one per exact tenant, app, environment and scope, in memory or a scrubbed file; a call no profile is keyed for, or a request its profile did not record, is refused, never sent. `localConnectorCalls` in `@substrat-run/vertical-host/connectors` takes it as `fetchFor`, opt-in, and its target may carry the call's `tenantId` and `scopeId`; without `fetchFor` every call is sent on `fetch`, as before.

### Patch Changes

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

- de4e1b6: `workerDoor` gains `storeCall(c, { mint, mintInput, binding, operation, input })`, K-64's store call for the common case (#3378): it runs the vertical's own mint operation (which calls `ctx.storeProof`) as the signed-in caller, then the host's store door on the routed scope as the same caller, which spends the proof, and answers what the store answered. A mint that answers anything but a proof for that binding and operation is refused before the store is reached.

### Patch Changes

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

### Patch Changes

- Updated dependencies [afbf6a0]
- Updated dependencies [469e099]
  - @substrat-run/contracts@0.233.0
  - @substrat-run/kernel@0.239.0

## 0.238.0

### Patch Changes

- Updated dependencies [354b35d]
- Updated dependencies [96a37a4]
- Updated dependencies [1c447c8]
  - @substrat-run/kernel@0.238.0
  - @substrat-run/contracts@0.232.0

## 0.237.0

### Minor Changes

- 33fcd4c: The delivery broker's queue has two moves, each recorded in Audit: resume a paused receiver now (its next send is still the one test message, and a failure pauses it again for twice as long), and send a message waiting on its retry now (its attempts kept, never ahead of an earlier message with its ordering key). The dashboard offers both on an app's Data › Delivery page to the team's owner or admin.
- e52d388: Open sign-up for a generated entry (`substrat.entry.signUp`): a stranger whose sign-in verified their address is let in with the role it names, and given the declared bootstrap shapes on the record its operation makes, only where nobody holds them yet (`grantEntityShapeUnheldIn`, `grantSignUpShapesLocal`, `bindNewcomer`, `workerDoor`'s `signUp`).
- f51992b: Track B (#3466): a scope's supervisor can check a relayed message's signed identity itself, behind `SUBSTRAT_SUPERVISOR_SIGNED_RELAY`, off by default.

### Patch Changes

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
  - @substrat-run/vertical-auth@0.42.0

## 0.236.0

### Minor Changes

- aa83d58: The delivery broker's queue can be read: what it still owes each receiver, each receiver's pause or slow-down and when it ends, and the oldest waiting messages with why each waits (due, retry, ordering, paused, slowed, expired). The tenant's owner or admin sees each message's content, the platform's staff do not. The dashboard shows it on an app's Data › Delivery page, above the dead letter.

### Patch Changes

- Updated dependencies [aa83d58]
  - @substrat-run/contracts@0.230.0
  - @substrat-run/kernel@0.236.0

## 0.235.0

### Patch Changes

- Updated dependencies [3c6fc24]
- Updated dependencies [ac408ee]
- Updated dependencies [8b9ef34]
- Updated dependencies [521a201]
- Updated dependencies [9398f79]
- Updated dependencies [560f4b5]
  - @substrat-run/contracts@0.229.0
  - @substrat-run/kernel@0.235.0

## 0.234.0

### Patch Changes

- 771d729: The connector call contract gains a connection-level `send` role: one message sent as a connection, with each attachment named by file and size and its bytes handed beside the call in process, answered as `connectorSendResult`. Microsoft 365's send through the email relay is now that call, made in the control plane's process; the relay still chooses the connection, reads the attachments and decides retries from the provider's status. A vertical-defined connector refuses a `send` call.
- Updated dependencies [e047994]
- Updated dependencies [771d729]
  - @substrat-run/kernel@0.234.0
  - @substrat-run/contracts@0.228.0

## 0.233.0

### Patch Changes

- @substrat-run/kernel@0.233.0

## 0.232.0

### Patch Changes

- Updated dependencies [918f7dc]
  - @substrat-run/kernel@0.232.0

## 0.231.0

### Patch Changes

- Updated dependencies [4b04443]
- Updated dependencies [0bb7447]
  - @substrat-run/kernel@0.231.0
  - @substrat-run/contracts@0.227.0

## 0.230.0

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

### Patch Changes

- c5172a4: The connector call contract has a `reconcile` role: one of a connector's own records read against the provider and landed in the one scope that record names, scoped like a sweep (#3377). Scrive's return path (the sweep, the callback, an explicit reconcile) is now such calls, one per dispatch ledger row: the connector is handed a `ScriveReturnDoor` (its ledger and the platform's `reconcile`) and no opener, and `runScriveCall` serves `reconcile` with the ledger and that scope's doors handed beside it. `firstPartyReturnDoor` in `@substrat-run/control-plane-api` opens the connection where the row says and refuses one it cannot open before the provider is asked; `scriveReturnCalls` is what it serves Scrive through. `reconcileScriveDispatch(door, instanceId)`, `sweepScriveReconciliations(door)` and `handleScriveCallback(door, ref)` no longer take `{ baseUrl }`: the call carries it. A vertical-defined connector refuses a `reconcile` call. What a signer, a sweep and a callback see is unchanged.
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

- 7d29b73: `/api/mcp/code` can hold `search` to a per-client policy (`mcp.code.clientPolicy`), intersected with the delegated scope and the person's keys; a bearer subject names its MCP client as `client` (#3705).

### Patch Changes

- f35dee5: The connector call contract has an `activity` role: a console's read of one connection that asks the provider, connection-level like a probe, carrying the console's `source` and `live` switches and answering `connectionActivity` (#3377). Scrive's archive read and its live join are now such calls: `runScriveCall` serves `activity` in process, with the ledger handed beside the call, and reads through the connection the call carries (`ScriveInspection.connection` replaces `open()`). The ledger alone is still read with nothing opened. A vertical-defined connector refuses an `activity` call. What the console shows is unchanged.
- Updated dependencies [9fb1665]
- Updated dependencies [8803a2e]
- Updated dependencies [7d29b73]
- Updated dependencies [f35dee5]
  - @substrat-run/contracts@0.224.0
  - @substrat-run/kernel@0.227.0
  - @substrat-run/vertical-auth@0.41.0

## 0.226.0

### Patch Changes

- 4672ad5: A key granted after an install was provisioned now reaches the install's scope when the vertical keeps no owner of record. The reconcile that the sweep and `substrat scope provision` run for such a vertical refreshes the scope's entitlements, but only where the scope already enforces them. A scope's health answer now carries the keys projected into it. `substrat scope status` lists them next to the workspace's keys and names any difference, and `substrat entitlements grant` and `revoke` say how to apply the change to running installs (#3721).
- Updated dependencies [ac7d2b2]
- Updated dependencies [74f641d]
- Updated dependencies [21c6884]
- Updated dependencies [ded5691]
- Updated dependencies [2bb922f]
  - @substrat-run/contracts@0.223.0
  - @substrat-run/kernel@0.226.0

## 0.225.0

### Minor Changes

- 2a1ff59: An opt-in MCP code-mode endpoint, `/api/mcp/code` (#3705): `mountOperations(…, { mcp: { code: {} } })` mounts it beside `/api/mcp`, which is unchanged. It lists one read-only tool, `search`, which finds the app's reads the caller could call. Each match carries the tool id `/api/mcp` takes, a summary and compact TypeScript signatures, and an answer holds at most 25 matches. It is its own protected resource, and it is off unless asked for.

### Patch Changes

- 1b5e68b: A role refused because a seat stored before holders were recorded (#2480) blocks it now says why the platform will not decide that seat's holder, and offers only the remedies that fit. A restore, including a preview's fork, names the scope its data came from as the one holding the seat, and a promote's refusal names the scope it quotes (#3721).
- Updated dependencies [1641e0e]
- Updated dependencies [1b5e68b]
- Updated dependencies [4679062]
  - @substrat-run/contracts@0.222.0
  - @substrat-run/kernel@0.225.0

## 0.224.0

### Minor Changes

- 95aebd0: An app's `/api/docs` shows its event contract beside its HTTP API (#3691). `mountOperations(…, { docs: { modules } })` serves the AsyncAPI 3 document of what those modules send and receive at `/api/asyncapi.json`, behind the same sign-in as `/api/openapi.json`, and the page offers both as one Scalar reference with a switch between **HTTP API** and **Events**: channels, send and receive operations, and each message's payload schema. The kernel exports `deliveryContractOf` and `declaredPayloadsOf`, the functions the checked-in `asyncapi.json` is written with, so the served document is the same contract. The generated entry passes the modules its host registers, so an app on one gets the events section with no route or Scalar setup of its own; the scaffold's entry is re-emitted with it. An app with no event contract renders its HTTP reference alone, as before.
- b6b62e1: The staff broker shadow comparison takes an optional `scopeId` and a lower commit-time bound `since`, applied on both sides before their limits and named back in the answer's `filter`; a deployment that answers without the filters it was asked for is refused (501) rather than shown as filtered (#3684).
- a7b79c7: The Auth Server's mail journal is compared with its delivery broker in shadow (#3695): the drain's pending read tells a deployment its broker mode (`listPlatformRequests` takes it), the issuer hands each new mail intent to its broker with ids and times only, and its deployment answers the staff comparison at `/internal/delivery-comparison`. `@substrat-run/adapter-cloudflare/delivery-broker` exports the broker class on its own, for a deployment that runs no scope object.
- c860c25: An install of a listed app is told about the update it was given within the major its script serves, with K-33's badge and the date it landed, after its version pointer has caught up too (K-65, #3539). A release into an earlier major records the version it replaced and when (`released` on its `earlier_majors` entry); the newest major's update is the `prod` move onto what its script runs. `GET …/scopes/:scopeId/release-notice` answers `update.at`, the kernel exports `releaseNoticeVersionIds`, and the dashboard's notice names the date. No update from another major, none from before the install was created, and nothing for the installer to approve.
- 5c87f3b: The router asserts the client's coarse geo to the vertical (#3708): `x-substrat-geo-country` (ISO 3166-1 alpha-2), `x-substrat-geo-region` (ISO 3166-2) and `x-substrat-geo-continent`, read from `request.cf`, which a dispatched worker cannot read. Contracts gains `routedGeo`, `routedGeoHeaders` and `routedGeoFromHeaders`; adapter-cloudflare gains `cloudflareRoutedGeo`; vertical-host gains `readRoutedGeo`, trusted on `readRoutedNode`'s terms. No city, coordinates, postal code or network.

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

### Patch Changes

- Updated dependencies [5d5f3ed]
- Updated dependencies [289cd2f]
- Updated dependencies [1aa89fd]
- Updated dependencies [0092dbe]
- Updated dependencies [1c6cc6c]
  - @substrat-run/contracts@0.220.0
  - @substrat-run/kernel@0.223.0

## 0.222.0

### Minor Changes

- 69c325b: D-81: a connector's secret field names the hosts its value may be sent to (`sentTo`), and `substrat push` and the control plane refuse one that names none or a host outside `outbound`. The `fetch` a vertical-defined connector is handed refuses a request elsewhere that carries the value, redirects judged hop by hop (`credentialBoundFetch` in the kernel). Scrive, Fortnox and Planima export where their credentials may go (`scriveCredentialHosts`, `fortnoxCredentialHosts`, `planimaCredentialHosts`), and the control plane's registrations declare every first-party connector's.
- f8dc58a: An erasure at the app a tenant's people come from reaches every app that takes its people from it (K-63). The control plane's subject erasure asks each dependent's door (`/internal/people/erase`, which `workerDoor({ people })` serves, and `devPeople().erase` locally) to remove the person's login and seat rows, the roles seated for them and their logins' links. The receipt's new `dependents` names each one and its outcome; one that does not answer is `outstanding`, kept by the platform and asked again by the scheduled pass until it answers, and never reported as erased before then.
- cf0db46: A delivery broker per (tenant, app, environment) (D-83, #3639). The scope of a named environment given connections of its own hands its messages off to that environment's broker, never production's, and every other preview or fork still hands off nothing. Production's broker keeps its name, `<tenant>/<app>`, and what it stores, with no step by anyone. Subject erasure reaches the environment's broker, and the dead-letter view, the delivery comparison, the shipped counts and the broker's telemetry name the environment, production when none is named.
- 6430df5: Child scopes on the hosted path (#2995, K-64): the Durable Object host and the hosted directory keep a scope's parent link, a deployed vertical's scope object holds its own (`childOf` on `/internal/provision`, answered back), `getChildScope` opens there, and the control plane drains `provision-child`. Archiving a parent archives its children in one directory unit. Every control-plane reap path reaps a parent's children first, and the hosted directory refuses a parent's reap until they are. A new scope of a type other than `home` is refused without a parent, a copy excepted. `listScopes` filters by `parentScopeId`.
- d7e511e: A scope runs its work due by event from its own alarm, with no scope sweeper in between (#3540). Once a pass has left that work to the alarm, the alarm runs it through the vertical's own host, the one `mountPlatformSurface` registers under the new `SCOPE_DUE_HOST_KEY`, so the host's door still holds the tenant, the lifecycle, the kill switch and the rewind hold. Until then, or when a bundle gives the scope no host, the alarm asks the sweeper, as before. The sweeper's pass stays the safety net. Behind the same switch as before (`SUBSTRAT_PURGE_DUE=event`), off by default.

### Patch Changes

- 652bcd2: A plugin that takes its people from another app declares it in `substrat.people` (its master and how long it keeps an answer). `substrat push` refuses a kept time above 300 seconds and a master that `substrat.calls` does not name, and the door clamps its wiring to 300 seconds, so no setting lengthens the revocation bound (K-63).
- 0b9b689: A vertical asks for a connection bind or unbind, a connect link's revoke, and a mail-in address request, rotation or revoke by writing (#3374, K-58 step 6, decision (d)(1)): `requestConnectionBind`, `requestConnectionUnbind`, `requestConnectLinkRevoke` and `requestMailInAddressChange` in `@substrat-run/kernel` write a platform intent, the control plane's drain runs the relay's own core for the scope and the person the kernel stamped (`relayWriteIntentHandlers`), and the outcome comes back as a kernel-authored event (`connection.binding-applied`/`-refused`, `connect-link.revoked`/`.revoke-refused`, `mail-in.address-applied`/`-refused`). The mail-in address never enters the journal. The relay routes stay accepted until step 7; vertical-host's deprecation notes name the replacements.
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
  - @substrat-run/vertical-auth@0.40.0

## 0.221.0

### Minor Changes

- 47c57ef: A synchronous read a vertical makes on its worker's own request path needs no platform credential (K-58 step 6, #3374 decision (d)(2)). The control plane accepts the caller the dispatch proves instead on the connection bindings, the poll-now, the checkout, the connect-link list and reading the mail-in address. A call it cannot prove, such as one from inside a Durable Object, still presents the credential, and every write still does. `listBindings`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress({ action: 'get' })` take `platformSecret` as optional and send it only when given one.
- 160b373: Scope types on the Durable Object (#2993): one `ScopeDO` class fixes a scope's type in its own storage at provision and runs on each scope only its type's modules. The hosted host records the type in the directory, `provisionScopeLocal` and `/internal/provision` take a `scopeType` (answered back once fixed), and a copy or a sibling takes its source's type. A scope's record carries `scopeType` when it is not `home`. On both hosts, a role that a vertical declares on other scope types only is refused at the scope-role doors.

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

- eca063b: A connector call role for a whole connection (`sweep-connection`, #3376): a vertical-defined connector may define `sweepConnection`, which reads the provider once for every bound scope and answers what each scope lands; the platform lands it in each scope's own deployment. Used only when each connection is swept from its own alarm (`CONNECTOR_SWEEP_OWNER=connection`, off by default).
- 5a7c352: A provider consent round started from an app is asked for by writing (K-58 step 6, #3374). The operation calls `requestConnect(ctx, { provider, returnUrl?, subjectRef?, ttlSeconds?, owner? })` after its permission check, and the worker redirects to `connectRequestUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId })`, the platform's own page, which reads the request out of the scope, spends it once and starts the round. No platform credential is used. `requestConnectUrl` is deprecated; the route it calls stays accepted until K-58 step 7.
- d99ca35: contracts: `DEV_OUTBOUND_ENV` and `devOutboundOf`, the declared outbound hosts `substrat dev` hands a dev process.
  vertical-host: `localConnectorCalls`, `heldToOutbound`, `connectorDoorOf` and `mountConnectorCalls`, so a local run calls a connector through the routes a deployment serves, held to the declared hosts.
  control-plane-api: `devConnectorPlatform`, the control plane's connector proxy run over a dev server's SQLite host.
  cli: `substrat dev` hands the dev script `substrat.outbound` as `SUBSTRAT_DEV_OUTBOUND`.
- 519ecf6: `workerDoor` takes `sites`: a request may select another scope of the routed tenant by `x-scope` or `x-site`, sign-in stays the routed scope's, and each provisioned scope is recorded in the tenant's site registry.
- 2ba3690: vertical-host: `workerDoor` takes a vertical's own options: `me` (what `/api/me` adds), `inviteLinks` (the invite-link routes, behind the vertical's admin gate) and `members` (the platform's member verbs), which a vertical that takes its people from another app may not name.
  model-emit: `renderEntry` takes a `door` module, whose `DOOR` is spread into the generated entry's `workerDoor`, typed by the `EntryDoor` it exports, and a `host` module, whose `configureHost(host)` runs on every host the entry builds.
- ad571cd: MCP: a tool can answer with image content. Declare the output field with `mcpImage` and name it in `mcp: { images: [...] }`; `mountOperations` sends it as an MCP image block ahead of the text block. PNG, JPEG, GIF and WebP, at most 1 MiB per image and 4 MiB per request, refused rather than cut. Other tools answer as before.
- f1ace58: ticket0 runs on a generated entry (#3524). `workerDoor` takes `services` (service accounts minted at provision, recorded in the identity directory, acted as with `door.service`), `ownerClaim`, `admitByAddress: false` and `unbind`, and hands a vertical's routes `door.caller`, `door.subject`, `door.liveReads` and `door.inviteDesk`. `renderEntry`, `pnpm lint:entry` and `substrat entry` read `substrat.entry.services` with the provision module's `SERVICE_ROLES`, and tell the host about them. `@substrat-run/adapter-cloudflare/client-context` exports `cloudflareClientContext` without loading `cloudflare:workers`. ticket0 serves the same routes as before, in the same order.

### Patch Changes

- c371644: Dependency updates: better-sqlite3 13.2.0, @babel/parser 7.29.15, Web Awesome 3.15.0, ai 7.0.179 and its OpenAI-compatible provider 3.0.94.
- 119da9c: Deprecate the exports that call up to the control plane with the platform credential and that no in-repo vertical uses (`requestConnectUrl`, the connect-link calls, the connection relays, `requestCheckout`, `mailInAddress`). They are removed in the next major.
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

## 0.219.0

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

### Patch Changes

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

- c4253aa: Broker to broker and request-reply (K-74, A3): a delivery broker given a `relay` hands each event it holds to every subscribing app's broker through the router, once per app, and takes theirs; each hop drops a repeat by message id. An event crosses only as the producer's own export read releases it (`exportOneVia`), and an app with no broker yet is a settled hop, not a retry.
  A request records who waits for it and until when; its reply is paired once and handed to a resume target, and a reply at or after the deadline is refused and logged. `BrokerRelay`, `RELAY_SUBSCRIPTION`, `BROKER_WAIT_MAX_MS`; the relay's tables are step 4 of `BROKER_SCHEMA`, and a subject's erasure in the broker reaches the requests, replies and failure texts it keeps there, and screens what arrives after.
  Contracts: `relayMessage`, `relayHandoff`, `relayEnvelope` (K-66's caller lines), `relayAnswer` and `BROKER_RELAY_PATH`, which the router may sign.
  `InProcessDeliveryBroker` and `defineDeliveryBrokerDO` take `relay` and expose `acceptRelayed`, `request`, `reply`, `waitOf` and `relayHops`. vertical-host's `/internal/broker-relay` door takes a `deliveryBroker` dep, and answers 404 without one.
  `brokerRelayContractSuite` and `createRelayTestNetwork`, run by both adapters. The platform entry is re-emitted for the new router-signed path.
- 7dcef43: Speech-to-text calls are metered (#3321): `createModelHost(...).transcribe` runs a transcription on the Workers AI binding through AI Gateway and records one `ModelUsageLine` counting the audio bytes sent (`unit: 'audio-byte'`, `quantity`), priced from the new unit rate card at a stated bytes-per-second basis. The line and the model-usage ledger carry `unit` and `quantity`, NULL on token lines.

### Patch Changes

- 8565b2f: A model call through the Workers AI binding now passes AI Gateway (#3320). `bindingGatewayFor(provider, { attribution, env })` gives the binding's `gateway` option: the five attribution keys as metadata, the gateway `CLOUDFLARE_AI_GATEWAY_ID` names (the account's `default` gateway otherwise), and `collectLog: false`, so no prompt or answer is kept. The model host passes it on every binding call, so the call is counted per tenant, scope and vertical as an HTTP call is. A vertical picks it up by upgrading and re-pushing.
- ee22045: A plugin whose master runs several instances in the tenant, with none bound, now answers 409 `conflict` naming the remedy (a tenant admin binds the instance) instead of 503 "retry", both for a person signing in and for a call made for a person (#3436). The person contract gains the refusal `master-conflict`.
- Updated dependencies [8565b2f]
- Updated dependencies [d818f4b]
- Updated dependencies [c1f350b]
- Updated dependencies [7e7e5af]
- Updated dependencies [66c2875]
- Updated dependencies [c4253aa]
- Updated dependencies [ad88c1a]
- Updated dependencies [d923f9b]
- Updated dependencies [ee22045]
- Updated dependencies [0516ad7]
- Updated dependencies [5db4c15]
- Updated dependencies [1c3b47f]
- Updated dependencies [5f58671]
- Updated dependencies [cc4a402]
- Updated dependencies [7dcef43]
  - @substrat-run/model-providers@0.6.0
  - @substrat-run/kernel@0.217.0
  - @substrat-run/contracts@0.215.0
  - @substrat-run/vertical-auth@0.39.0

## 0.216.0

### Patch Changes

- Updated dependencies [40c58f5]
- Updated dependencies [84ad789]
  - @substrat-run/kernel@0.216.0

## 0.215.0

### Patch Changes

- Updated dependencies [291c401]
- Updated dependencies [27b025e]
  - @substrat-run/kernel@0.215.0

## 0.214.0

### Minor Changes

- fdfcc48: A store can now connect its own Fortnox company. When each install of an app is a store that keeps its own books, the app starts the consent round from the store with `owner: 'scope'` (`requestConnectUrl`), and the round ends in that install's own connection, bound to that install alone, so each store lands only its own company's ledger. A re-consent of the same company from the same store rotates its connection, and the same company connected from another store is that store's own. The dashboard lists the connection on its install's Integrations tab, marked as its own, and disconnecting it stops only that store's sync. A Fortnox connection made from the dashboard or a connect link stays the tenant's, as before. In `@substrat-run/control-plane-api`, the connect-url relay takes `owner: 'scope'`, and `POST /tenants/:tenantId/connections/consented` stores and binds a scope's own round after verifying its signed state.

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/kernel@0.214.0
  - @substrat-run/model-providers@0.5.104
  - @substrat-run/vertical-auth@0.38.5

## 0.213.0

### Patch Changes

- Updated dependencies [b6ac54e]
- Updated dependencies [86b1995]
  - @substrat-run/contracts@0.213.0
  - @substrat-run/kernel@0.213.0
  - @substrat-run/model-providers@0.5.103
  - @substrat-run/vertical-auth@0.38.4

## 0.212.0

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/kernel@0.212.0
  - @substrat-run/contracts@0.212.0
  - @substrat-run/vertical-auth@0.38.3
  - @substrat-run/model-providers@0.5.102

## 0.211.0

### Minor Changes

- 48f81c6: A hosted vertical's connector deliveries now go out within seconds of the commit, and a large backlog drains instead of being dead-lettered (#3365). Routed connector deliveries have a room of their own (`MAX_PENDING_CONNECTOR_DISPATCHES`), so module intents and sweep reports no longer take their slots. A delivery that finds the room full is no longer counted as an attempt. It stays due, and the scope asks for a drain. The control plane runs a kicked drain in a per-scope object (`PlatformDrainKickDO`) rather than the router's `waitUntil`. The drain re-lists and refills until the backlog is gone, and runs again while more remains. The scope's sweeper pass and a connection being connected or rotated each ask for a drain. Staff can re-drive a failed connector intent or a dead-lettered executor delivery with `POST /tenants/:t/scopes/:s/redrive`, audited as `redriveDelivery`.
- e50545c: A W3C trace id now follows a request across every app it touches. The router continues the incoming `traceparent` when it is well formed, and starts a new trace when there is none or it is malformed. It puts the trace on the request it dispatches and names its id as `traceId` on its own request line. The trace goes on to every call the platform makes for that request: peer calls, store calls and connector calls. Each hop continues it under a new span. The invocation line has an optional `traceId`, so one request can be followed across apps, and a `ctx.log` line joins it through its `invocationId`. A trace id is a correlation id only and grants nothing. A caller's `tracestate` reaches the routed app only beside the trace it belongs to. No platform hop after that carries one, and a call to a third party gets no trace header from the platform. Contracts adds `TRACEPARENT_HEADER`, `TRACESTATE_HEADER`, `parseTraceparent`, `traceIdOf` and `nextTraceparent`. The kernel adds `currentTraceparent`.
- d4b2c07: contracts: the wire envelope's version 2 (`substrat-wire/2`, K-66) adds the caller app, caller scope and actor lines. `verifyWireEnvelope` accepts both versions and refuses a version 2 caller row that does not fit its target (`caller`); signers still send version 1 unless told otherwise. `wireVerifiedCallerOf` reads what a verified version 2 call signed, and `wirePersonActor` binds an `onBehalf` token. The capability record's `envelope` may now be `2`.
  control-plane-api: the platform entry verifies both versions, hands a verified version 2 call's caller and actor to the vertical in the isolate (never a header), and writes the envelope version on its wire line. An upload records `envelope: 2`; the fleet walk reads an unrecorded script's version from its own entry.
  vertical-host: `/internal/vertical-invoke` refuses a call whose body disagrees with the caller and actor its verified version 2 envelope signs, a different `onBehalf` token included.
  control-plane: ships the uploader that gives every pushed version the entry that verifies both envelope versions.
  contract-tests: the capability record suite accepts `envelope: 2` and refuses a version no entry verifies.

### Patch Changes

- f059ec8: `serveAttachment`, and so `GET /api/attachments/:attachmentId`, answers a file the caller may not read with the 404 of an unknown id instead of a 403.
- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0
  - @substrat-run/kernel@0.211.0
  - @substrat-run/model-providers@0.5.101
  - @substrat-run/vertical-auth@0.38.2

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
  - @substrat-run/model-providers@0.5.100
  - @substrat-run/vertical-auth@0.38.1

## 0.209.0

### Patch Changes

- Updated dependencies [fa85e62]
- Updated dependencies [fdb06f6]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/kernel@0.209.0
  - @substrat-run/vertical-auth@0.38.0
  - @substrat-run/model-providers@0.5.99

## 0.208.0

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0
  - @substrat-run/kernel@0.208.0
  - @substrat-run/model-providers@0.5.98
  - @substrat-run/vertical-auth@0.37.9

## 0.207.0

### Minor Changes

- 98e8423: Preview forks can copy less than all of prod (#3232). `substrat preview create --sample <n>` copies the newest n rows of each table, among those whose parents it copied, and the events, attachments, grants and links about them. `--max-rows <n>` counts the rows a fork would copy before it starts and refuses it above n, with the count and the largest tables; `--sample-over-cap <n>` copies that sample instead. The generated deploy workflow passes them from the `SUBSTRAT_PREVIEW_SAMPLE`, `SUBSTRAT_PREVIEW_MAX_ROWS` and `SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP` repository variables; unset, a preview copies prod whole as before.

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/kernel@0.207.0
  - @substrat-run/model-providers@0.5.97
  - @substrat-run/vertical-auth@0.37.8

## 0.206.0

### Minor Changes

- 5244ed9: The platform keeps what Cloudflare bills it for, per tenant, vertical and scope: a daily cost rollup reads each closed day of Workers CPU, Durable Object requests, rows read and written, storage write units and duration from Cloudflare's analytics, with the 95% confidence interval where a dataset is sampled, and attributes each row through the directory (a Durable Object to the scope whose object id the directory recorded, a script to its vertical, version and owner on that day). Quantities only, no price. Each scope's object id is learned from the script that holds its data (`/internal/scope-object-id`), and staff read the rollup at `GET /meters/cloudflare-costs` and load an older snapshot day at `POST /meters/cloudflare-costs/days`.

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
  - @substrat-run/vertical-auth@0.37.7
  - @substrat-run/model-providers@0.5.96

## 0.205.0

### Minor Changes

- b83cf97: Subject access (D-74), the door: `POST /tenants/:t/scopes/:s/subjects/:id/access` returns one person's package (their events and records, other people masked, recipients marked not available) with an HTML page, and records a `subjectAccess` admin row holding counts and the request's reference. A team's owner or admin runs it from a new Personal data section of the app's Data tab, behind `dashboard:subject-access`, and Audit shows it under their name.

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/kernel@0.205.0
  - @substrat-run/model-providers@0.5.95
  - @substrat-run/vertical-auth@0.37.6

## 0.204.0

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0
  - @substrat-run/kernel@0.204.0
  - @substrat-run/model-providers@0.5.94
  - @substrat-run/vertical-auth@0.37.5

## 0.203.0

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/kernel@0.203.0
  - @substrat-run/model-providers@0.5.93
  - @substrat-run/vertical-auth@0.37.4

## 0.202.0

### Minor Changes

- 54fbd42: The model host takes `stream: true`: the reply is streamed and assembled into the same run and usage line, so an upstream that closes a long unstreamed call keeps a streamed one open; a stream that fails partway throws the provider's own error and records nothing. An OpenAI-compatible row asks for usage on a streamed call. The code review reader streams its call and has a higher output cap.

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [54fbd42]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/model-providers@0.5.92
  - @substrat-run/kernel@0.202.0
  - @substrat-run/vertical-auth@0.37.3

## 0.201.0

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0
  - @substrat-run/kernel@0.201.0
  - @substrat-run/model-providers@0.5.91
  - @substrat-run/vertical-auth@0.37.2

## 0.200.0

### Minor Changes

- 12ea0e6: vertical-host exports `refuse` and `refuseStatus`, so a vertical answers a refusal it decides itself as the same RFC 9457 problem document the host does; the connector-attachment 404 answers one too. vertical-auth's unserved `/api/auth/*` 404 and the scaffold's dev-server 401 and unknown-`/api` 404 are problem documents, with `error` beside `detail`.
- f648aa8: One WooCommerce product or order that cannot land no longer stops everything after it. A row the connector cannot read faithfully (a decimal-comma price, a stock count that is not a number) is skipped at once; any other failure on one record holds only its own walk, for three passes, before it is skipped too, and orders keep landing meanwhile. Skipped records are kept with their error, tried again hourly, and cleared when they land. The connection's activity reads "stalled at product 123" or "synced — 2 skipped", with each record's error. `listBindings({ …, health: true })` in `@substrat-run/vertical-host` answers each binding's health — the records it waits at and the ones it skipped — and lists the tenant's connections bound to the scope too, marked `owner: 'tenant'`. The `connectionBindingHealth` schema is in `@substrat-run/contracts`, and `ConnectionScopeBinding` in `@substrat-run/control-plane-client` may carry it.

### Patch Changes

- d93c0de: A refusal that declares its code answers that code's status, even when its message contains a runtime-fault phrase such as "transient issue" or "Internal error". It was answered 502. The phrases still mark a throw that declares no code as a 502 platform fault (#3225).
- Updated dependencies [53679f8]
- Updated dependencies [5f0276e]
- Updated dependencies [d08db0d]
- Updated dependencies [2c4a11d]
- Updated dependencies [20cdb03]
- Updated dependencies [d62a936]
- Updated dependencies [eb34bb2]
- Updated dependencies [12ea0e6]
- Updated dependencies [f648aa8]
  - @substrat-run/contracts@0.200.0
  - @substrat-run/kernel@0.200.0
  - @substrat-run/vertical-auth@0.37.1
  - @substrat-run/model-providers@0.5.90

## 0.199.0

### Minor Changes

- cdd061a: A `provision-tenant` request can name the requester's verified address as `instance.ownerEmail`. The new scope's owner seat then opens no first-sign-in window, and only a sign-in whose issuer verified that address claims it. A claim link still works.

  A vertical's `onProvision` hook must pass `ownerEmail` on to `setPendingOwner` and return what it answers. The provision route refuses (501) a request naming an address that the hook did not report reserved, and the platform fails such a `provision-tenant` request without activating the scope, so a vertical that cannot reserve the seat never leaves the window open on a tenant reported as created. Deleting a scope deletes the address its seat was reserved for, and a claim clears it.

  `GET /api/me` (`mountSession`) adds `ownerAddressReserved: true` to its `needs-setup` answer while the seat is reserved for an address, so an app offers a sign-in there instead of sending the owner for a claim link; the address is never in the answer. A worker that resolves its own callers uses vertical-auth's new `resolveSignedIn`, which claims a reserved seat for the verified address after `resolvePrincipal` finds nobody.

- 1227128: Your app can take payments through your own Stripe account. Connect Stripe from the dashboard with a restricted key; Test connection names the account and says whether it is live or test mode. A connection stays on that account and mode: a new key for the same one replaces the old, and a key for another account, or a live key replacing a test one, is refused and is connected as a new connection. Your app's worker calls `requestCheckout()` from `@substrat-run/vertical-host` to open a hosted checkout and sends the buyer to Stripe's page. The outcome lands back through the operation your app declares, as a `paymentChange`, a new provider-neutral payment shape in `@substrat-run/contracts`. Stripe's webhook only prompts the platform to read the outcome back from Stripe, and a regular pass catches anything a webhook missed. One reference is never charged twice, and a preview never charges anyone.

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0
  - @substrat-run/vertical-auth@0.37.0
  - @substrat-run/kernel@0.199.0
  - @substrat-run/model-providers@0.5.89

## 0.198.0

### Minor Changes

- 344f406: `mcpScopeOptions(c, subject)` hands a delegated MCP call's delegation to the endpoint's per-tool check and returns the `getScope` options that carry it to the kernel, so every permission check the operation makes is held to the delegated scope, not only the tool's leading key.
- f57381d: The peer door takes a call made for a person (#3161): `/internal/vertical-invoke` accepts `onBehalf`, answers `PEER_CLIENT_OPERATION` itself, and runs an admitted call as the person with the token's scope as the ceiling, while the calling vertical passes the scope's peer admission (declared, switched on) (`PlatformSurfaceDeps.peerClient`, `delegatedPeer`). `workerDoor` gains `people` (a dependent signs people in through its master, and caps a call made for a person to its own declared `delegations`), `refreshTokens`, and `peerAs` (a master calls a plugin as the signed-in person); `peerClient().invoke` carries `onBehalf`.

### Patch Changes

- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [f57381d]
- Updated dependencies [db1b0df]
- Updated dependencies [70d8dc5]
- Updated dependencies [f57381d]
- Updated dependencies [f57381d]
- Updated dependencies [e52951e]
  - @substrat-run/contracts@0.198.0
  - @substrat-run/kernel@0.198.0
  - @substrat-run/vertical-auth@0.36.0
  - @substrat-run/model-providers@0.5.88

## 0.197.1

### Patch Changes

- Updated dependencies [f3c4166]
  - @substrat-run/contracts@0.197.1
  - @substrat-run/vertical-auth@0.35.2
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
  - @substrat-run/vertical-auth@0.35.1
  - @substrat-run/model-providers@0.5.87

## 0.196.0

### Patch Changes

- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0
  - @substrat-run/vertical-auth@0.35.0
  - @substrat-run/kernel@0.196.0
  - @substrat-run/model-providers@0.5.86

## 0.195.0

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0
  - @substrat-run/kernel@0.195.0
  - @substrat-run/model-providers@0.5.85
  - @substrat-run/vertical-auth@0.34.1

## 0.194.0

### Minor Changes

- 0dab770: A deployed vertical can hold its sample world in a seeded preview (#3108). `workerDoor({ world })` serves `/internal/seed-world` and `/internal/personas`, which seat the world's personas only in a clean-room preview; `seatWorldWith` and `personaPrincipal` seat them through the vertical's own identity directory, as the same principal on every push. A persona marked `invited` is offered but never seated. The template's sample world moves to `src/world.ts`.

### Patch Changes

- Updated dependencies [7d95a78]
- Updated dependencies [0dab770]
  - @substrat-run/kernel@0.194.0
  - @substrat-run/contracts@0.194.0
  - @substrat-run/vertical-auth@0.34.0
  - @substrat-run/model-providers@0.5.84

## 0.193.0

### Patch Changes

- 15e97c6: The router kick drains the scope a platform intent went into, not only the routed one: `onPlatformRequests` reports the scope, `kickFlags` writes it into `x-substrat-platform-request`, and the control plane honours it within the routed scope's tenant and vertical. A vertical-defined connector's binding can be polled on request (`verticalConnectorScopeSync`), so its connect-time sync and "sync now" run instead of answering 501.
- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0
  - @substrat-run/kernel@0.193.0
  - @substrat-run/model-providers@0.5.83
  - @substrat-run/vertical-auth@0.33.2

## 0.192.0

### Patch Changes

- Updated dependencies [d272d9b]
  - @substrat-run/kernel@0.192.0
  - @substrat-run/vertical-auth@0.33.1
  - @substrat-run/contracts@0.192.0
  - @substrat-run/model-providers@0.5.82

## 0.191.0

### Minor Changes

- ca94c35: An invited person is let in by the address their sign-in provider verified, with no link to click: the worker door finds the open member invite naming that address and binds them to it (`admitByAddress`, both hosts' `exchangeBecomeLinkById`). `workerDoor({ invites })` mounts `POST /api/member-invites` and its withdrawal, which run the vertical's own operation as the caller. A member invite's link now expires after 14 days, and one naming an address is accepted only from a verified holder of that address.

### Patch Changes

- 86e51bd: A person a member invite names gets in on a local dev server too: `devMemberInvites` keeps a dev server's invites and admits the invitee by the address the issuer verified, through `devLogin({ admit })`, and mounts the same `/api/member-invites` routes the worker door does (now `mountMemberInvites` in vertical-auth). The template's dev server admits invited people, both entry files show how to name `invites`, and the builder wires them for a model with an invite: its skills say how, and the `member-invites` gate refuses a build that leaves the worker, the dev server or the screen unwired.
- 86e51bd: Member invites: `exchangeBecomeLinkById` exchanges only a link carrying the label it is given, and the door passes the member invite's. An address has one open invite per scope (a second is 409), a withdrawal asks who may withdraw before it takes anything, accepting a link answers someone already in with their principal, and the door asks the directory again only after a contested exchange.
- Updated dependencies [5464d57]
- Updated dependencies [ca94c35]
- Updated dependencies [86e51bd]
- Updated dependencies [86e51bd]
  - @substrat-run/kernel@0.191.0
  - @substrat-run/vertical-auth@0.33.0
  - @substrat-run/contracts@0.191.0
  - @substrat-run/model-providers@0.5.81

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
  - @substrat-run/model-providers@0.5.80
  - @substrat-run/vertical-auth@0.32.3

## 0.189.0

### Minor Changes

- dde9f11: `mountOperations` serves the OpenAPI document its `/api/docs` page renders, at `/api/openapi.json`, derived from the operations it mounts and read through `resolveStub`. The page read a root `/openapi.json` that the template and every generated app never served, and that a dev server's Vite proxy and a hosted app's worker-first routes did not reach, so the reference said the specification was unavailable. `docs: { info }` names the derived document, and `docs: { document }` serves one the app already builds.

### Patch Changes

- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/contracts@0.189.0
  - @substrat-run/kernel@0.189.0
  - @substrat-run/model-providers@0.5.79
  - @substrat-run/vertical-auth@0.32.2

## 0.188.0

### Minor Changes

- 8bbd127: `workerDoor` joins a person the first time they reach a scope, through the `join` a worker names, and then gives them every shape its `permissions` declare `bootstrap` with `holder: 'self'`, once, so a revoke stays revoked (`grantSelfShapesLocal`, `grantEntityShapeOnceIn`). A hosted owner could sign in and then not create anything. The template's worker says where a join goes.

### Patch Changes

- Updated dependencies [8bbd127]
- Updated dependencies [da48705]
  - @substrat-run/kernel@0.188.0
  - @substrat-run/contracts@0.188.0
  - @substrat-run/vertical-auth@0.32.1
  - @substrat-run/model-providers@0.5.78

## 0.187.0

### Minor Changes

- 86f40c2: A generated app can sign people in once it is deployed. `workerDoor` in `@substrat-run/vertical-host/worker-door` owns the login round-trip, `/api/me`, the owner claim and the provisioning hooks, and hands every operation the caller's verified address. The template's worker uses it, and its `ConfigDO` store is replaced by the `IdentityDO` store `AUTH`. Member invites are not in it yet: a worker that wants them mounts `mountInviteRoutes` with its own admin gate.

### Patch Changes

- Updated dependencies [c31c3d6]
  - @substrat-run/contracts@0.187.0
  - @substrat-run/kernel@0.187.0
  - @substrat-run/vertical-auth@0.32.0
  - @substrat-run/model-providers@0.5.77

## 0.186.0

### Minor Changes

- 5ece1dc: A model request takes `abortSignal` and `maxRetries`, so a host with a deadline can abort a call and make one request one HTTP call.
- 6a3b322: contracts: `codeForRefusalStatus` (the code a status-only refusal carries, never moving its status) and `problemCodeOf` (the taxonomy code a parsed refusal body declared).
  control-plane-api: `ConnectionRelayError` and `ConnectUrlRelayError` carry the `code` their status does, and their refusals answer with it.
  vertical-host: the connection, connect-url, connect-link and mail-in errors expose the platform refusal's code as `problemCode`, and read its sentence with `problemDetail`.

### Patch Changes

- Updated dependencies [589ae99]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0
  - @substrat-run/kernel@0.186.0
  - @substrat-run/model-providers@0.5.76

## 0.185.0

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0
  - @substrat-run/kernel@0.185.0
  - @substrat-run/model-providers@0.5.75

## 0.184.0

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0
  - @substrat-run/kernel@0.184.0
  - @substrat-run/model-providers@0.5.74

## 0.183.0

### Patch Changes

- Updated dependencies [6a85238]
- Updated dependencies [c17ba1a]
- Updated dependencies [aa567d3]
  - @substrat-run/kernel@0.183.0
  - @substrat-run/contracts@0.183.0
  - @substrat-run/model-providers@0.5.73

## 0.182.0

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0
  - @substrat-run/kernel@0.182.0
  - @substrat-run/model-providers@0.5.72

## 0.181.0

### Patch Changes

- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0
  - @substrat-run/kernel@0.181.0
  - @substrat-run/model-providers@0.5.71

## 0.180.0

### Patch Changes

- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0
  - @substrat-run/kernel@0.180.0
  - @substrat-run/model-providers@0.5.70

## 0.179.0

### Minor Changes

- 1784e1c: Requests can be counted and filtered by the process state they moved an entity to. The invocation line carries `processStates` (each lifecycle move as `<entityType>:<state>`, never an id), the invocation record header and the router's request datapoint (`ROUTER_REQUEST_POINT.processStates`, blob 12) carry it too, and the tenant request reads take a `state` facet. A request that made several moves is counted under each one.

### Patch Changes

- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0
  - @substrat-run/kernel@0.179.0
  - @substrat-run/model-providers@0.5.69

## 0.178.0

### Patch Changes

- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0
  - @substrat-run/kernel@0.178.0
  - @substrat-run/model-providers@0.5.68

## 0.177.0

### Minor Changes

- e3f681a: A deployment can ask for an immediate poll of its scope's bindings of one provider (`/internal/connections/sync`, `syncConnections` in vertical-host) and reads what each poll did; Fortnox answers it through `pollFortnoxScope`, and `sweepFortnoxLedger` takes an optional `scopeId`.
- fafa51e: The event drain now prunes a scope's outbox: a row drained to the lake more than 90 days ago is deleted once every local consumer of its type has taken it, unless its type is exported to another vertical or it is its entity's newest event. History reads cover that window and older history is in the lake; a scope walk resumed below the pruned range refuses with `WatermarkPruned`, so a mirror resyncs. A consumer added later backfills only the retained window. Scopes that never drain are never pruned.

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
- Updated dependencies [90ca456]
- Updated dependencies [de5ea61]
  - @substrat-run/contracts@0.177.0
  - @substrat-run/kernel@0.177.0
  - @substrat-run/model-providers@0.5.67

## 0.176.0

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
  - @substrat-run/model-providers@0.5.66

## 0.175.0

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0
  - @substrat-run/kernel@0.175.0
  - @substrat-run/model-providers@0.5.65

## 0.174.0

### Minor Changes

- b8b837b: A declared route may answer more than one success status. It lists them in `statuses` (for example `[200, 202]`), a plain return answers the first, and a handler picks another by returning `answered(status, body)`. `mountRoutes` refuses a status the route does not list, and the OpenAPI document lists each status.

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0
  - @substrat-run/kernel@0.174.0
  - @substrat-run/model-providers@0.5.64

## 0.173.0

### Minor Changes

- 77318c1: Requests carry a line count. `InvokeOptions.onLogLines` reports how many `ctx.log` lines a call wrote under its invocation id, including the consumers its post-commit tail ran inline, and it reports them for a failed call too. Both scope hosts report it. The invocation line carries it as `logLines` (`null` when not recorded), and the tenant request reads return it.

### Patch Changes

- 6e52001: A request's route is always the pattern that answered it: a value a handler writes into the invocation record is replaced, and `InvocationRecord.route` is read-only. An upgrade (101) response no longer carries the invocation record header, which the router cannot strip from one. The tenant request reads refuse a `path` facet value that is not a route (`<METHOD> <pattern>`).
- Updated dependencies [77318c1]
  - @substrat-run/kernel@0.173.0
  - @substrat-run/contracts@0.173.0
  - @substrat-run/model-providers@0.5.63

## 0.172.0

### Minor Changes

- e8e51ba: Requests can be counted and filtered by entity type. The invocation line carries `entityTypes` (the sorted distinct entity types its events were about), the invocation record header and the router's request datapoint (`ROUTER_REQUEST_POINT.entityTypes`, blob 10) carry it too, and the tenant request reads take an `entity` facet. A request touching several types is counted under each one.
- 279c6f3: Requests can be counted and filtered by the route that answered them, including requests that reached no operation. The invocation line carries `route` (the method and the registered route pattern, never the called path), the invocation record header and the router's request datapoint (`ROUTER_REQUEST_POINT.route`, blob 11) carry it too, and the tenant request reads take a `path` facet.
- da655bf: A scope created by `provision-sibling` now gets its owner already signed in. The provision request carries `parentScopeId`, and `IdentityDO.setPendingOwner(scopeId, owner, parentScopeId)` binds the new scope's owner seat to the login the parent scope binds to that owner. Before this change, the seat opened the 15-minute first-sign-in window, so whichever login reached the new scope first became its owner. Pass `b.parentScopeId` from your `onProvision` hook to get this. If the parent binds no login to the owner, the seat waits for a claim link and no first sign-in can take it.

### Patch Changes

- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
  - @substrat-run/contracts@0.172.0
  - @substrat-run/kernel@0.172.0
  - @substrat-run/model-providers@0.5.62

## 0.171.0

### Minor Changes

- e3f11a8: A paged scope copy can now catch up on the writes its source takes while it is read, so a later release can copy a busy scope without needing a quiet moment. A dump page read with `capture` opens a capture on the source and names each row by its source rowid (`rowids`). `exportDumpChanges` (`/internal/export-changes`, `exportScopeChanges`) hands over what was written since, in batches, and the final batch ends the capture at the write revision the copy is true at. `stageDumpChanges` (`/internal/stage-changes`, `stageScopeChanges`) applies a batch to the destination's stage, and `endDumpCapture` (`/internal/capture/end`, `endScopeCapture`) ends a capture whose copy stopped. A capture nobody asks for within one copy lease ends before the next write. Nothing calls these yet, and copies behave as before.

### Patch Changes

- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0
  - @substrat-run/kernel@0.171.0
  - @substrat-run/model-providers@0.5.61

## 0.170.0

### Minor Changes

- f0e000d: A declared route (`defineRoutes`) can name `responseHeaders`. Its generated client method then answers `{ body, headers }`, and `headers` holds only the headers it names. A GET route's input field declared as an array is read by `mountRoutes` from every repeat of its query key, with each value coerced like the array's element. The generated client sends such a field once per value. A client whose routes declare neither gets the same output as before. Every generated client now answers a failed response whose body is not JSON (an HTML error page from a proxy, say) with an `ApiError` carrying its status, where it used to throw a `SyntaxError`.
- 0bc0f4a: Add `listBindings` and the `/internal/connections/bindings` relay: a scope reads its own connections bound to it, with the last successful sweep and the last failed one in the platform's words.
- d449bd5: Add `upsertConnection`, `bindConnection` and `unbindConnection`: a vertical's worker stores a connection, and binds or unbinds a scope's own connection to that scope with its own options, without hand-writing the relay calls.

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0
  - @substrat-run/kernel@0.170.0
  - @substrat-run/model-providers@0.5.60

## 0.169.0

### Minor Changes

- 9e6412c: `HostAdmin.revokeFromConnection` takes one key back from a live connection on one scope, the inverse of a scope-level `grantToConnection`: the scope's grant tuple goes first, then the directory record is tombstoned so no reconcile delivers it again, and the action is audited only when something changed. Hosted, the tuple is removed through the new `/internal/connector-revoke` route of the deployment serving the scope; a deployment on an older `@substrat-run/vertical-host` cannot take it, and the call refuses with `ConnectorRevokeUnsupported` without changing anything. `ConnectionInspector.unbindScope` drops a connection's binding to one scope.

### Patch Changes

- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/contracts@0.169.0
  - @substrat-run/kernel@0.169.0
  - @substrat-run/model-providers@0.5.59

## 0.168.0

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0
  - @substrat-run/kernel@0.168.0
  - @substrat-run/model-providers@0.5.58

## 0.167.1

### Patch Changes

- @substrat-run/contracts@0.167.1
- @substrat-run/kernel@0.167.1

## 0.167.0

### Patch Changes

- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0
  - @substrat-run/kernel@0.167.0
  - @substrat-run/model-providers@0.5.57

## 0.166.0

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0
  - @substrat-run/kernel@0.166.0
  - @substrat-run/model-providers@0.5.56

## 0.165.0

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0
  - @substrat-run/kernel@0.165.0
  - @substrat-run/model-providers@0.5.55

## 0.164.0

### Minor Changes

- 3225234: Inbound mail (#2611). A scope can have an address on the platform's receiving subdomain (`in.substrat.run`) that mail is forwarded to, and each message lands through the operation its vertical declares (`connections: [{ provider: 'mail-in', operation, permission }]`), with attachment bytes stored on the entity that operation answers. Each address is its own `mail-in` connection: granted the declared key on its one scope, rotatable (mail in flight moves to the new address) and revocable, and the actor of everything a delivery writes. Unknown or revoked addresses, messages over 25 MiB and senders off an address's allowlist are refused at SMTP time; an allowlisted sender must be proven by DMARC/DKIM for `From:` or SPF for the envelope, read from the receiving MX's own stamp only. Accepted mail is stored before the SMTP answer, deduplicated on `Message-ID`, delivered straight away and retried by the connector pass, and dead-lettered after eight attempts. contracts: `mailInChange`, `mailInMessageAnswer`, `mailInAddress`, the relay shapes and limits. vertical-host: `mailInAddress` asks for, reads, rotates or revokes the scope's address from the vertical's worker (a proven caller is required).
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
  - @substrat-run/model-providers@0.5.54

## 0.163.0

### Patch Changes

- a22b1e3: Ask reads everything the person asking can read (#2283). Every declared GET route of the dashboard is now a tool, called through the route's own handler as the caller, so the assistant has exactly the person's access: the team's apps and activity, members and invites, the audit log, domains, observability metrics, traffic, logs and requests, deployments, releases, failures and previews, findings and rules, plus each app's process map and a finding's evidence. Only reads: a test pins that no write route is offered. Tool outputs are redacted where they are free text (a member's address in the roster is kept, an address inside a log line is not), cut to fit the protocol's bound with `truncated: true`, and a question may take up to six model calls. vertical-host: a run's steps now report each tool call that failed (`toolErrors`), so a host can show why.
- Updated dependencies [ad35e20]
- Updated dependencies [60eb041]
- Updated dependencies [2eedfee]
  - @substrat-run/kernel@0.163.0
  - @substrat-run/contracts@0.163.0
  - @substrat-run/model-providers@0.5.53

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

- Updated dependencies [3310b4d]
- Updated dependencies [7d71f13]
  - @substrat-run/kernel@0.162.0
  - @substrat-run/contracts@0.162.0
  - @substrat-run/model-providers@0.5.52

## 0.161.0

### Minor Changes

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

### Patch Changes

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
  - @substrat-run/model-providers@0.5.51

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

- 649cbda: The model host can run tools and conversations (#2283). `run()` now also takes `messages` (a conversation, ending with the user's turn) in place of `prompt`, and `tools`: each `{ description, input, execute }`, with `input` a Zod schema the model's arguments are parsed with. A tool call runs `execute` and hands its result back, up to `maxSteps` model calls (default 4, at most `MODEL_MAX_STEPS`, 8). The guard still runs once per request, and the usage line covers every step, priced per step. `run.steps` lists each model call with its tool calls and results. A request with both or neither of `prompt` and `messages`, or a `maxSteps` out of range, is refused before the guard. Existing calls with `prompt` are unchanged.
- 95bdb79: A prod promote is refused when the release's roles would hold a scope's reconcile (#2446).

  - **The promote asks the scopes it moves.** When a pushed vertical's release declares a system-held role, `POST /verticals/:slug/channels/prod/promote` reads, before anything moves, the roles each scope the promote would move onto it stores and the role keys seated there: every live (`active`, `suspended`) primary scope already on the serving script, and a private vertical's owned installs the adopt moves. It judges the release's role set with the reconcile's own rule (`reservedRoleSetRefusal`, through the new `releaseRoleSetRefusal`) and the reservations the release's registry marks. A scope that would refuse it, a seated person's role made `holder: 'system'` among the cases, refuses the promote with a 409 (`roleRefusals`, narrowed to the caller's tenant), and nothing is served, adopted or moved. The digest and export-break acknowledgements do not pass it; only staff's `roleStateUnjudged` (below) skips the read.
  - **Who is asked nothing.** A release with no system-held role and no role key its registry leaves undeclared (`releaseRolesAskScopes`), and an embedded vertical, whose roles are its host's and not defined by any reconcile of the registry.
  - **Bounds.** One promote reads at most `roleStateScopeCap` scopes (default 500), eight at a time in (tenant, scope) order. A promote that would move more is refused with a 503 that names the two ways through, never judged in part: raise `roleStateScopeCap`, or, as staff, promote with the new `acknowledge.roleStateUnjudged` (contracts' `promotionAcknowledgement`), which skips the read and is recorded in the promote's audit row with the other acknowledgements. A confined caller sending it is refused (403).
  - **Skew.** A deployment that predates the read, by its route (404) or by its scope host's `roleStateLocal` (the route's 501), is moved unjudged; the promote counts it in its answer (`roleStateUnread`) and logs `promote.role-state.predates`. Its reconcile still refuses a role set it cannot define. Any other failed read refuses the promote with a 502 and nothing moved (`roleStateUnreadable`), and what the deployment answered is logged (`promote.role-state.unreadable`).
  - **Who sees what.** A confined caller sees only its own tenant's scopes by id in every one of these answers, every other tenant as a count, and never what a deployment answered; staff see the scopes and the detail.
  - **New surface.** vertical-host: `GET /internal/role-state?tenantId&scopeId`, behind the platform gate every `/internal` route has, read-only, answering the optional `VerticalScopeHost.roleStateLocal` (501 without it, which a promote counts as predating the read). It names role keys, permissions and holders, never a principal. adapter-cloudflare and adapter-sqlite: `roleStateLocal(tenantId, scopeId)`. kernel: `RoleState`, `registryReservations`, `releaseRoleSetRefusal`, `releaseRolesAskScopes`. control-plane-api: `VerticalClient.roleState` and the `roleStateScopeCap` option. contract-tests: `roleStateContractSuite`.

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

### Patch Changes

- f0b5904: A stored attachment can always be read back through the connector attachment route (#2519). A filename with a character outside Latin-1 (an en dash, an accented capital, an emoji) or a content type a header refuses made the route throw, so a file both upload routes had accepted could not be read by a connector. The record header is now printable ASCII (non-ASCII characters are `\uXXXX` escapes in the same JSON, so a client that predates this change parses it unchanged), and the response's own `content-type` falls back to `application/octet-stream` when the stored type is not header-safe. The client reads the content type from the record, which carries the stored value exactly.

  **New refusals, at every door that stores an attachment.** An upload is now judged by one schema, `attachmentUploadFields` (with its bounds in `ATTACHMENT_FIELD_MAX`, both in `@substrat-run/contracts`), and refused before a byte is written when its filename is over 512 UTF-16 units, its content type over 255, its entity type over 128, its entity id over 255 or its creator over 128. The connector upload routes (multipart and streamed) answer 400 naming the field. These bounds keep the record a read-back carries under 8.2 KiB; a 400-character path still stores. `attachmentRecord` itself is not bounded, so a row stored before these bounds still parses and reads back.

  A record already stored with a string long enough to push the read-back header past 10 KiB is read back with every string brought to its bound: a filename, entity type, entity id or creator is cut and ends in `…`, and a content type over 255 is sent as `application/octet-stream`, both in the record and as the response's own `content-type`. A creator that is a JSON actor and is cut stops being parseable JSON: the `…` at its end marks it. The bytes, size, sha256, visibility and dates are exact, and a record that fits the header is sent as stored. Nothing stored is rewritten. A stored row that does not parse as an attachment record is now answered as a server error (500), not a 400. An upload link's entity is bounded the same way at the mint, so a link no redemption could use is refused to the minter.

- bc51fe0: Stop writing hash-only member invites, and announce when the accept side stops. `createInvite` (and the identity directory's method of the same name) now requires the `become` capability id the invite's link is, and refuses a missing or empty one before anything is written, so no new hash-only row can be created. Every route in this package and in vertical-host already passed one. A caller that passed `null`, or left the argument out, now fails to compile, and an untyped call throws.

  `createLegacyInvite` in `@substrat-run/vertical-auth/member-directory` is the explicit way to write a hash-only row. It exists for test fixtures that cover the rows still pending, takes the directory's SQL handle rather than being a method of the identity directory, and is removed with the legacy branch.

  Hash-only invites that are already stored still accept by their hash for now. `claimInvite`'s legacy branch stops admitting in the first vertical-auth release published on or after 2027-01-09, at least 90 days after 2026-10-11, when the last route that wrote a hash-only invite stopped doing so. Before that release, the platform counts the hash-only invites still pending on hosted scopes and withdraws any that remain. An invite that is still outstanding then needs to be sent again. `legacyInviteCount` and the `legacy-invites-pending` log line keep reporting what is left.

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
  - @substrat-run/model-providers@0.5.50

## 0.159.0

### Patch Changes

- 6aad0fb: Record bounded, credential-free authentication checks on request invocation logs. Bearer verification distinguishes invalid issuer/audience, expiry, signature, discovery/key failures and app/delegation policy refusals; MCP records caller-resolution outcomes and early refusal problem codes. Request details show these checks, including a verified token followed by a caller refusal. Authentication responses and admission policy are unchanged.

  Upgrade and re-push a vertical with the updated auth and host packages to produce the diagnostics. Older lines remain readable and do not imply authentication succeeded.

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0
  - @substrat-run/kernel@0.159.0
  - @substrat-run/model-providers@0.5.49

## 0.158.0

### Minor Changes

- 3ca238f: Serve `/api/docs` automatically when mounting operations, with a self-hosted renderer under `/api/docs/renderer.js`. The reference reads the app's `/openapi.json` using its existing session and explains authentication failures or unavailable specifications. Apps can retain a previously registered reference or opt out with `docs: false`; no asset build changes are needed.

### Patch Changes

- @substrat-run/contracts@0.158.0
- @substrat-run/kernel@0.158.0
- @substrat-run/model-providers@0.5.48

## 0.157.0

### Minor Changes

- 156febd: Discover the per-instance sign-in issuer through the standard auth route by default when mounting MCP. Publish protected-resource metadata and challenge unauthenticated clients with its URL, so team-auth-server clients can register themselves without per-vertical discovery wiring. Existing deployments must update both host and auth packages and redeploy. Explicit issuer overrides, audience validation, and operation permissions are preserved.

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0
  - @substrat-run/kernel@0.157.0
  - @substrat-run/model-providers@0.5.47

## 0.156.0

### Patch Changes

- Updated dependencies [8bbf7e9]
- Updated dependencies [c5052f9]
- Updated dependencies [55a4dae]
- Updated dependencies [1344288]
  - @substrat-run/kernel@0.156.0
  - @substrat-run/contracts@0.156.0
  - @substrat-run/model-providers@0.5.46

## 0.155.0

### Patch Changes

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
- Updated dependencies [10b7e03]
  - @substrat-run/contracts@0.155.0
  - @substrat-run/kernel@0.155.0
  - @substrat-run/model-providers@0.5.45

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
  - @substrat-run/model-providers@0.5.44

## 0.153.0

### Patch Changes

- Updated dependencies [1a064a0]
  - @substrat-run/kernel@0.153.0
  - @substrat-run/contracts@0.153.0
  - @substrat-run/model-providers@0.5.43

## 0.152.0

### Patch Changes

- 8c04244: A declared route (`mountRoutes`) whose handler answers outside its declared output now throws `RouteOutputMismatch`, an `internal` error, instead of a plain `Error`. The taxonomy renders it as a `500` with no `detail`, so the schema's issues no longer reach the caller, and an app whose error handler fell back to `400` for an unclassified throw no longer tells the caller to look at what they sent. The route name and the issue paths (never a value, an array index written `[]`, at most ten distinct) ride on the error as `route` and `issuePaths`, for the app's own log. `issuePathsOf(issues)` is exported for a log line that names a parse failure the same way.
- Updated dependencies [482e9b7]
  - @substrat-run/contracts@0.152.0
  - @substrat-run/kernel@0.152.0
  - @substrat-run/model-providers@0.5.42

## 0.151.0

### Minor Changes

- e829918: Delegated calls at a vertical's MCP endpoint: another app of the team acting for a user, with a token the team auth server minted by RFC 8693 token exchange.

  `@substrat-run/vertical-auth`: a bearer carrying `act` is now refused on every configuration unless the vertical opts in with `delegation: { actors }` (on `instanceAuthFor`, `selectAuthProvider`, `oidcRpAuthProvider` or `oidcAuthProvider`). On `instanceAuthFor`, `actors` may be a list or a function of the install's delivered wiring (`{ identity, config }`). A resolver that throws, or returns nothing usable, admits no delegated token.

  `AuthProvider.resolve` takes an optional third argument, `{ delegated }`: the MCP endpoint's channel, `mcpChannelOf(c)` from `@substrat-run/vertical-host`. A delegated token is admitted only through it. An admitted token must:

  - name a listed actor of this issuer;
  - be issued to that actor;
  - carry a non-empty `scope`;
  - carry an `iat` no more than 30 seconds ahead of the verifier's clock;
  - live no longer than five minutes (`exp − iat`; `maxLifetimeSeconds` can lower that, never raise it);
  - have exactly the channel's resource as its only `aud`, on the request's own origin.

  A call without the channel refuses it. That covers a REST route, a stray handler, and `resolve(headers)` alone. The resolved `AuthSubject` then carries `delegation: { actor, scope }`.

  Two other refusals apply on every configuration:

  - A token carrying a `substrat_delegation` claim but no `act` (the token exchange's intermediate assertion) is never accepted as a bearer.
  - On a shared issuer, a token whose `aud` is another app's MCP endpoint is refused even when it was issued to this app's own client. This includes this app's own endpoint on another of its hostnames, and any spelling of the endpoint (case, trailing slash, percent-encoding).

  `@substrat-run/vertical-host`: `mountMcp` sets a channel for the span of its own `resolveStub` call, and `mcpChannelOf(c)` reads it (`null` everywhere else, and nothing a request sends can set it). `setMcpDelegation(c, subject.delegation)` hands the admitted delegation back. Every `tools/call` is then refused, in-band and before the operation runs, unless the tool's leading permission key is in the delegated scope. A tool with no single leading key (`narrows`) is outside every scope. If a bearer carries `act` and no delegation was handed over, every tool call is refused.

  Every route `mountOperations` mounts answers a bearer carrying `act` with a `401`, before resolving the caller.

  The MCP endpoint is now the only route at its path:

  - A route registered before it that Hono would dispatch there, by any method but `OPTIONS` (`/mcp`, `/:slug`, `/:slug?`, a regex parameter), now throws at mount.
  - A second `mountOperations` on the same base path now throws at mount too, because the first endpoint is already there.
  - The endpoint answers every method but `OPTIONS` itself: `POST` is MCP, and anything else is a `405`. A route registered after it never runs there.
  - Not judged: `app.use`, `app.all` and `app.mount`, `OPTIONS` routes, and `*` catch-alls.

  `McpTool` gains `permission`, the leading key.

### Patch Changes

- 5436493: Every `405` the MCP endpoint answers carries `Allow: POST`, as RFC 9110 requires, so a client can learn which method is served there.

  A delivered `audience` is checked on a delegated token too, so one that is not the MCP endpoint's resource admits no delegated token. That still fails closed. The bearer verifier now logs a warning when a host that opted in to delegation on a shared issuer has a delivered `audience` and the MCP endpoint's channel names another resource. It warns once per isolate for each issuer and audience, and names the field, not its value.

  The MCP endpoint's mount-time check now judges earlier routes against the path the endpoint really answers at, including an `app.basePath()` prefix. A route on a `basePath` app that would answer there now throws at mount, and a root route at the unprefixed path no longer does, since it is not in the way.

  Every refusal of a mount is now judged before `mountOperations` or `mountMcp` registers anything, so a refused mount leaves the app as it was. That covers a route already at the endpoint's path, one of the mount's own operations there, an operation no registered module provides, and two operations whose names render as one MCP tool name (such as `desk/a.b` and `desk/a/b`). The error names the mount that raised it.

  **Behaviour change:** a `*` is now judged as Hono's `TrieRouter` reads it, wherever it is. #2398 skipped every pattern with a segment that is exactly `*`. Now a route with a `*` segment that `TrieRouter` dispatches to the endpoint's path throws at mount when it is registered before the mount with a method. That covers `*`, `/*`, `/api/*`, `/api/mcp/*`, `/*/mcp` and `/*/*`, so a `GET *` fallback is among them. A `*` segment that misses the path, such as `/other/*`, is not refused, and `/api/mc*` still is.

  Remedy, one line: register the fallback after the mount (`mountOperations(app, …)` first, then `app.get('*', …)`), or make it middleware (`app.use('*', …)`, which is not judged) that answers only once `await next()` has found nothing.

  Not judged, and stated:

  - `app.use`, `app.all` and `app.mount`, and `OPTIONS` routes.
  - The routes of an app this one is later mounted into with `app.route()`.
  - The `*` forms that the default router dispatches there and `TrieRouter` does not match. Hono's routers do not all agree on `*`, so these are not refused: a `*` inside a segment, such as `/api/*cp`, and a pattern ending in two or more `*` segments that reaches the path only if its last `*` matches nothing, such as `/api/*/*` or `/*/*/*` (`/*/*` matches `/api/mcp` segment for segment, and is refused).

- 8273013: `/internal` refusals ("this deployment cannot …", the `countOnly` 400) and the live-read refusals (426, 501, 403, 401) answer `application/problem+json` problem documents instead of `application/json` `{ error }`. Statuses and the `error` sentence are unchanged, and the live refusals keep their `x-substrat-live` header. The 426 title (`Upgrade required`) comes from `@substrat-run/contracts`, released with it.
- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
- Updated dependencies [a00c87a]
  - @substrat-run/contracts@0.151.0
  - @substrat-run/kernel@0.151.0
  - @substrat-run/model-providers@0.5.41

## 0.150.0

### Minor Changes

- 52cc41f: A request can be traced. When a trace sink is installed (the `substrat.trace-sink` slot on `globalThis`; nothing installs one yet), `SqliteScopeHost` hands it each permission check, SQL statement, emitted event, `ctx.log` line, input-validation failure and the error that ended the call, and `invocationLog` hands it the HTTP half and the outbound calls. A refused check says why: the roles that hold the permission and the roles the caller has. SQL is recorded with its parameters only when the sink asks for them (`capture.sqlParams`), minted secrets withheld; an event is recorded by type and entity, never its payload. With no sink installed, nothing is recorded and nothing changes. A sink that throws never fails a request. The platform entry is re-emitted for the new hook.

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
  - @substrat-run/model-providers@0.5.40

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
  - @substrat-run/model-providers@0.5.39

## 0.148.0

### Minor Changes

- c4a0352: An operation can mint a single-use, short-lived upload URL for one attachment on one entity, so a caller with no session (an MCP client's shell, a `curl`) uploads a file without sending base64 through a tool call. An `attachmentTargets` entry opts in with `uploadLinks: { maxBytes, contentTypes? }` (at most 25 MiB; absent, a mint is refused), and `ctx.attachments.mintUploadUrl({ entity, filename?, maxBytes?, ttlSeconds?, visibility? })` returns `{ id, secret, path, expiresAt, maxBytes, filename }`. It checks the target's `writePermission` on the entity as the caller, for a principal only, and lives ten minutes by default and an hour at most. `ctx.attachments.revokeUploadLink` and `ctx.attachments.uploadLinks` take a link back and list them, never with the secret.

  `mountUploadLinkRedeem` from `@substrat-run/vertical-host` mounts `PUT`/`POST /api/attachment-uploads/:entityType/:entityId/:secret`. It reads the body under the link's size, decides the media type (the request's, else the extension, else the bytes; PDF, PNG, JPEG and GIF must match their bytes) and hands it to `ScopeHost.redeemUploadLink`, which writes it through the ordinary attachment write: bytes first, then the row and `attachment.added` in one transaction, authored by the principal who minted the link and checked against the target's `writePermission` as them again at redemption. The link is spent in that same transaction, so any refusal leaves it unspent. Answers: 201, 404 (unknown secret, or a path naming another target), 410 (used, expired or revoked), 413, 415, 403. The answer is `no-store`, carries no `ETag` or `Location`, and drops the CORS headers an outer layer set. `invocationLog` writes the secret segment of that path as `[redacted]`.

  Only the secret's SHA-256 is stored, in the new kernel-owned `_substrat_upload_links` table, and a module that persists the secret is refused as it is for `ctx.capabilities`. A copy of a scope starts with no links. Three kernel-authored events, `attachment.upload-link-minted`, `attachment.upload-link-redeemed` (written with the `attachment.added` it caused, and naming the attachment) and `attachment.upload-link-revoked`, join the reserved set. `ScopeHost` gains `inspectUploadLink` and `redeemUploadLink`, both optional like `getCapabilityAttachments`. `lint:permissions` renders an _Upload links_ section for a vertical that declares one, and `@substrat-run/contract-tests` adds `uploadLinkContractSuite`, which both adapters run. Existing upload routes and their behaviour are unchanged.

- a8b0842: Add a staff/service API and `substrat connection bind|bindings` for existing Planima and Fortnox connections. Verify the landing permission in the serving scope before binding, reject copy or mismatched-vertical targets, and audit binding changes. Read hosted connector permissions from the serving deployment rather than the control plane's placeholder scope. This door does not grant new authority or change sweep cadence.

### Patch Changes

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
  - @substrat-run/model-providers@0.5.38

## 0.147.0

### Minor Changes

- d5a7045: Smaller MCP tool results. A result is now sent once, as compact JSON in the text block, where it used to be sent twice (a text block and `structuredContent`) and indented. A read whose output names its columns also takes an optional `fields` argument that keeps only those columns of each entry; an unknown name is refused in-band with the valid ones listed.
- 7a1ab65: An app that keeps no owner of record (no `resolveOwner` hook) now receives what each new version declares on its existing installs. Until now its reconcile answered 501, so an install provisioned before a version that adds a peer, a schedule or a connection grant never received it, and a peer's calls stayed refused.

  The platform's reconcile and `substrat scope provision` now ask for the ownerless reconcile (`ownerless: 'seat'`). The vertical seats only the tuples its running version declares: schedule grants, peer permissions, and the connection grants the platform delivers. It also re-applies the switches the platform recorded off. It changes nothing else. It writes no owner, leaves roles, entitlements, identity links and sealing keys as they are, and reconciles no entity-grant shapes. It answers `owner: null`. `substrat scope provision` then says the owner was not re-sourced, and that a locked-out owner is not repaired by it. An app that keeps an owner of record but has none for the install still answers 409, and is retried until the record exists. An entitlements delivery does not ask for the ownerless reconcile and is refused as before. `adapter-cloudflare` adds `seatScopeLocal`, which only seats a scope already provisioned for that tenant.

  The console's "Re-run provisioning" says the same when no owner was re-sourced. The "What this app calls" panel now names the second reason a target can grant an app nothing: its install predates the version that declares the app as a peer.

- 4d14a81: Subject erasure reaches scope stores. `shredSubject` calls `substrat.erase` after the scope-side redaction and before the subject key is destroyed, so a store that errors leaves the key and a retry converges. The receipt gains `storeErasures`. An orchestrated erasure calls the stores once, through the platform's own path to the store script, and passes that result into `finalizeSubjectShred`.

  Erasure fails closed (#2242). A scope that may hold a store has its stores erased, and one whose stores cannot be named or reached refuses the erasure (503) with the key kept. A Cloudflare host with no control plane, a store binding and no `scopeStores.vertical` refuses `unavailable` instead of answering an empty list. The control plane's rule is gated on the store-kind registry, so while no kind is registered erasure proceeds as before. `ControlPlaneApiOptions.storeKinds` names the registry a control plane judges against (`STORE_KINDS` by default).

- 1ce756e: An invocation line names the scope-store calls a request made: the binding, the operation, whether it succeeded, and how long it took. The vertical passes nothing. The platform runs each request in an `AsyncLocalStorage`, and a store stub reads the request's record from there. An observer passed to `getScopeStore` still wins, and a call made outside a request is neither logged nor refused. The input is not on the line, and neither is the store's error body. A request that made none keeps the line it had. A request that made more than 16 has its first 16 named and the rest counted in `storeCallsDropped`.

  A store operation name is now a fixed label: no `@`, no whitespace, no `:`, at most 64 characters (`storeOperationName`). The door refuses any other name before the call, so it never reaches a line. A kind's catalog is held to the same rule.

  The platform entry imports `node:async_hooks`. A wrapped script that has neither `nodejs_als` nor `nodejs_compat` is uploaded with `nodejs_als` appended to its flags. A script that opts out with `no_nodejs_als` keeps its flags; with no `nodejs_compat` either, its line names no store calls.

- b854efd: A scope dump carries its scope stores. `stores` lists each binding with its kind and opaque tables, and defaults to an empty list, so a dump from before stores still loads. On a host that runs its stores itself (the pure adapter, in dev and in tests), export, import, restore and snapshot carry them, and reap and fork delete wipe them before the scope's own storage goes. A restore refuses, before anything is written, a binding that is not bound, a store of another kind, and stores for a scope with no vertical. The scope's tables load before its stores. A backup copies the stores unsealed, and a masked export omits them.

  Hosted, the control plane reaches the stores through its own path to the store script (#2254), never through the vertical. With no store kind registered it reaches none, and every copy runs as before.

- 1ad1426: The platform can call a scope store's reserved operations. `substrat.size` answers `{ bytes }`, `substrat.erase` takes `{ subjectId }` and answers `{ erased }`, `substrat.export` answers `{ tables }`, `substrat.import` takes `{ tables }`, replaces the object and answers how many tables it wrote, and `substrat.wipe` answers `{}`. `callReservedStoreOperation` is the only caller, and it refuses any other name. `HostAdmin.scopeStoreSizes` reads each declared binding and writes the access log.
- b4bb938: A restore re-erases tombstoned subjects from scope stores without ever refusing the restore. The replay reads the target scope's erasure marks and, when the source is a scope of the same tenant on this host, the source's too. When the source is unknown (another host's backup, an upload, a deleted snapshot), the restore still lands and returns `storeErasureIncomplete: true` with `storeErasureSourceUnknown: true`; the restore route answers `incomplete` and `sourceUnknown`. The result is present only when `storeErasuresReplayed > 0` or `storeErasureIncomplete`; absent means no erasure had to be replayed and none is missing, which is also what `restoreScope` returned before. The kernel exports `replayStoreErasures`, which both adapters and the control plane use. A hosted snapshot reports its fork's replay on its answer the same way. The restore route refuses, before any write, a dump store whose binding the destination's version does not declare or whose kind differs. The control plane now names a scope's stores from the version its script runs, through one resolver, `scopeStoresOf`, used for backup, full pull, the full tenant export, snapshot, reap, restore, erasure and the sweep. Before, an install on the serving pin was backed up, reaped, restored and erased without its store. The router's route read applies the same rule, and gives a scope pinned to a script other than the current serving one no store. A store list that cannot be resolved refuses with 503 once a store kind is registered (`mayHoldScopeStores` in contracts), and a hosted control plane with no route to the store scripts refuses rather than skips (`unreachablePlatformScopeStores`). A store-call validator is no longer duplicated: the store-call request uses contracts' `storeOperationName`, which also refuses whitespace other than a space. An orchestrated shred with no platform path to the stores no longer hands the host an empty erasure list, so a host with co-located stores erases them in the finalize, as its direct shred does. A vertical no longer serves `/internal/scope-store-sizes`, `/internal/scope-store-erase`, `/internal/scope-store-export` or `/internal/scope-store-import`, and `VerticalClient` loses `scopeStoreSizes`, `scopeStoreErase`, `scopeStoreExport` and `scopeStoreImport`: the control plane signs the object name and calls the store script itself, for size, erase, export, import and wipe, so the vertical holds neither the store namespace nor the key.

### Patch Changes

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
  - @substrat-run/model-providers@0.5.37

## 0.146.0

### Minor Changes

- a55d75e: Every response to a stamped request now names its request (#2192).

  The id the platform mints for a request, the invocation id the dashboard's request view opens, goes out as an `x-substrat-request-id` header (`REQUEST_ID_HEADER`) on every response the request gets. That covers an operation's answer, a refusal, an error the envelope rendered, a vertical's own routes and a response passed straight through. The platform's entry sets it, so a hosted vertical carries it after the next control-plane deploy without a new push, and the `invocationLog` middleware sets it where no platform entry runs. A cross-origin browser reads it only where the response exposes it: `mountPublicSurface`, which answers CORS for the vertical, now exposes it, and a vertical that answers its own CORS lists `REQUEST_ID_EXPOSED_HEADERS`.

  A problem body rendered for such a request carries the same value as `requestId`. That includes a refused permission's 403, which `mountOperations` answers through `mountPlatformSurface`'s envelope, and a vertical's own `problemResponse`. It is a new optional member of the `problem` schema, so every published OpenAPI document gains it.

  Module code reads the same id as `ctx.requestId`. In an operation it is the request's id, and `null` on an in-process call that carried none. In a consumer it is the delivery's id, the one its invocation line carries: the originating request's when the event is delivered inside that call, and a freshly minted one on a retry, a drain, or the tail of a call that carried no id. In a schedule run it is the run's id. Harness code reads it as `requestIdOf(c)`. The id is opaque, and a request nothing stamped answers exactly as before.

### Patch Changes

- Updated dependencies [381f120]
- Updated dependencies [a55d75e]
- Updated dependencies [56b0af0]
  - @substrat-run/contracts@0.146.0
  - @substrat-run/kernel@0.146.0
  - @substrat-run/model-providers@0.5.36

## 0.145.0

### Minor Changes

- f49cc49: A binding shape whose `bind` a version dropped stays guarded: a later version may not remove it, move its holder, or drop one of its keys unretired while any install has people bound through it (#2184).

  Dropping `bind` stops new links and leaves the people already bound holding the shape. The binding-shape gate judged only the registry's `bind`, so once a version dropped it, a later version could remove the shape and strand them. Each install's reconcile now reports the binding shapes links have ever bound in it (the scope's sticky `shape-bound` records), the directory records them beside the receipt, and the gate counts a bootstrap shape with a table holder as binding wherever an install bound it.

  - contracts: `bindingShapeBreaks(from, to, boundEver?)` and `assertNoBindingShapeBreak(…, { boundEver })`; `mayHoldBound(shape)`. `Scope.boundShapes` (`{ versionId, types }`, counting only while `versionId` is the receipt's).
  - kernel: `topUpEntityGrantShapes`'s last pass answers `boundEver`. `ReconcileOutcome.boundShapes`, written by `markScopeProvisioned` in the same write as the receipt. `PROVISIONED_VERSIONS_SQL` groups by the reported set and by the version each install runs (rows stay per version and set, not per install), and **takes five parameters now: bind them with `provisionedVersionsParams(vertical, serving, ownerTenant)`**. `installReconciled(scope, runningVersionId)` takes the version the scope runs. A receipt behind what its installs run is judged as unreported for what they run (`strandJudgmentsOf`, the one rule both adapters' doors apply). `boundEverOf`, `boundShapesColumn`, `boundShapesOfColumn`. An install that has not reported is behind, in the same share of the sweep's window as one behind on its retirements, and **a `reconcileScopeFn` must now resolve `{ retirementsFinished, boundShapes }`** for an install to stop being reconciled each pass.
  - adapters: a directory migration adds `scopes.bound_shapes` (nullable, no backfill: every existing install reconciles once more, and until it does it is judged as having bound every table-held bootstrap shape of its version). The hosted `provisionScopeLocal` (adapter-cloudflare) answers `boundShapeTypes` whenever it reconciled shapes; a kill switch clears the column with the receipt.
  - vertical-host: `/internal/reconcile` answers `boundShapeTypes`. As with the retirement count, a vertical needs **both** packages at this release to report it; a version with no bootstrap shape held by a table needs neither.
  - control-plane-api: `reconcileOutcomeOf` reads the answer, keeping the types of the sent shapes held by a table.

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
  - @substrat-run/model-providers@0.5.35

## 0.144.0

### Minor Changes

- f84eb3a: A declared HTTP surface for routes whose handlers are host code rather than operations (#2170). `defineRoutes` in `@substrat-run/contracts` declares each route's method, path, input and output in the shape an operation uses, with the same compile-time check that every `{var}` in a path names an input field, and `RouteImpl<typeof routes, Ctx>` is the handler map it requires: a route with no handler, a handler with no route, or a return the declared output would not accept is a compile error. `mountRoutes` in `@substrat-run/vertical-host` mounts the set under a base path that may carry parameters of its own. It resolves a per-request context first, so a caller with no session is refused before their input is read, then types the query string by the declared shape, refuses an input the declaration does not accept with a 400, and parses the handler's answer on the way out, so the response carries exactly the declared fields and a handler answering outside them is a 500 naming the route. `@substrat-run/model-emit`'s client config no longer requires an `entities` bag, so a route set with nothing stored of its own can have its browser client generated.

  The dashboard's findings routes are the first on it. They now live at `/api/teams/{teamId}/findings…` and answer for the team their URL names, not the team in the `sb_team` cookie. The cookie is shared by every tab, so a tab showing one team could read another team's findings after a second tab switched. A team the caller is not in is a 404 rather than their own team.

### Patch Changes

- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
- Updated dependencies [134e6c2]
- Updated dependencies [6dc8097]
  - @substrat-run/contracts@0.144.0
  - @substrat-run/kernel@0.144.0
  - @substrat-run/model-providers@0.5.34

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

- 88a4380: **Deprecated:** a status read from an error's sentence (part of #113). `classifyError`, and with it `mountOperations`, `mountPlatformSurface` and `problemResponse`, still answers a throw that declared no code with 403 for "permission denied", 404 for "not found" or "unknown scope", and 409 for "invalid transition" or "immutable". A later release stops reading the sentence, and such a throw will answer 400 like any other unrecognised one. Until then a match logs `vertical-host.untyped-refusal` in the vertical's own logs, naming the code that keeps the status. Each worker isolate logs a given code and first 120 characters of the sentence once (a longer sentence is logged cut to those 120, marked `… (truncated)`), and goes silent after 100 such lines; the status is unaffected either way. Declare it where you throw, with the same sentence: `substratError('not_found', …)` answers the same 404 with the same `detail`, and adds `code`.

  No status changes in this release. The scaffold's two missing-record refusals (`customer not found`, `bike not found`) now declare `not_found`. `ControlPlaneClient.assertScopeActive`'s unknown-scope refusal is still a `ControlPlaneError` with status 403, and now also declares `not_found` (new optional `ControlPlaneErrorDetail.code`, surfaced as `ControlPlaneError#code`), so a vertical rethrowing it keeps answering the 404 it answers today. Its `status` and its code disagree (403 against `not_found`) on purpose for this release, so neither reader's answer moves; the gate's other three refusals (unknown tenant, tenant or scope not active) declare no code yet.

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
  - @substrat-run/model-providers@0.5.33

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

### Patch Changes

- 6a00cfc: **`ControlPlaneError#problemCode`** reads the taxonomy code the plane's problem document declared (#113), so a caller can branch on what a refusal is instead of on its sentence. It is `undefined` for a body that named no code: an `about:blank` relay, a route the plane does not have, a transport error, or an error raised on the caller's side.

  **`vertical-host`'s `/internal/query`** recognises the read-only console's refusal by its `validation_failed` code instead of the words `read-only console`. The status (400) and the sentence are unchanged.

- Updated dependencies [6a81de3]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0
  - @substrat-run/kernel@0.142.0
  - @substrat-run/model-providers@0.5.32

## 0.141.0

### Patch Changes

- 6a05977: Track per-script scope copies in a directory ledger before any are written, through confirmed carries, adopts and rebinds; retry fenced cleanup, and drain recorded copies during reap. Coordinate subject redaction across recorded copies before destroying its key. A copy move whose request died is settled by the scheduled sweep once its lease runs out, so it no longer blocks erasure or reap. A destination restore carries the move's lease and refuses itself once it has run out. After a confirmed adopt-serving or cross-lineage rebind, the copy left in the old script is deleted by the sweep, under the same fence as a carry's source; take a snapshot first to keep a way back.
- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
- Updated dependencies [6a05977]
  - @substrat-run/contracts@0.141.0
  - @substrat-run/kernel@0.141.0
  - @substrat-run/model-providers@0.5.31

## 0.140.0

### Minor Changes

- 6154fd9: An operation can now send email as part of its own transaction (#2102). `requestEmail(ctx, mail)` writes the send as a platform intent. If the operation fails, nothing is sent. Once it commits, the platform sends the mail, as the platform's address or through the tenant mailbox that covers `from`, exactly as the relay routes it. A throttled or failing provider is retried, waiting as long as the provider's `Retry-After` asks, and the result comes back as an event the vertical can consume: `email.sent` (with the provider's message id when it gives one), `email.refused`, or `email.dead-lettered` after 10 transient failures. Each event names the request id `requestEmail` returned. It is written on the `about` entity when the mail names one. Passing the recipient's `subjectId` classifies the queued send, so a subject erasure cancels it and removes the address and message. The synchronous relay is unchanged and stays for code with no operation around it.

  `@substrat-run/contracts`: `SEND_EMAIL_KIND`, `sendEmailRequest`, the three outcome event types (kernel-authored, so `ctx.emit` refuses them), `emailOutcomePayload`, and `platformOutcomeEvent`, the one shape a settle may write.

  `@substrat-run/kernel`: `requestEmail`, and `settlePlatformRequestIn`, the settle both adapters now share. A settle may carry one outcome event. It is written in the settle's transaction, and only when that settle moves the row out of `pending`. `MailSendResult` gains an optional `messageId`, and `MailSender.send` documents the error contract the retry reads: a numeric `status`, and `retryAfter` in seconds.

  `@substrat-run/adapter-sqlite`, `@substrat-run/adapter-cloudflare`: `settlePlatformRequest` accepts `event` and dispatches it to the scope's consumers. The Durable Object takes it through a new `settlePlatformRequestWithEvent` verb, so a settle without an event still reaches an older DO class.

  `@substrat-run/control-plane-api`: `sendEmailHandler` for the drain. A handler may return `deferred` (not tried, no attempt counted), and an outcome's `event` is passed to the settle.

  `@substrat-run/vertical-host`: the settle route accepts the event.

  `@substrat-run/contract-tests`: the evented settle is in the scope-host contract.

  `@substrat-run/adapter-email`: `SendResult.messageId`, read from Cloudflare Email Service's response.

- 55e6241: A key added to a declared entity-grant shape now reaches the people who already held the shape (#2071). Before this, a release that added a key to a shape such as a person's grants on their own record only reached people linked after the deploy, while `PERMISSIONS.md` listed the key as held.

  - Declare the shape `bootstrap: true` in `ENTITY_GRANTS` (`definePermissions({ entityGrants })`). Only a bootstrap shape is reconciled. A shape without the flag is a sharing shape, reached through `ctx.grant`, and is never reconciled or backfilled. The flag appears in the pushed permission registry, so it moves that vertical's permission digest once, and `PERMISSIONS.md` §4 gains a column saying which shapes are topped up.
  - Give the shape with `grantEntityShapeLocal(scopeId, principal, entity, permissions)` on a CP-less host, or `HostAdmin.grantEntityShape` on any host. You no longer grant its keys one at a time. It writes every key plus a marker that records the person as a holder of the shape on that entity.
  - There is nothing to wire. The platform's reconcile (`/internal/reconcile`: the sweep after a listed promote, and the repair route) reads the shapes from the reviewed registry of the version it reaches, the same object the permission digest covers, and sends them in the body. `mountPlatformSurface` forwards only those. A vertical's code cannot name shapes of its own, so what is topped up is exactly what a promote acknowledged. Each holder gets the keys the shape gained. A first-install provision carries none: nobody holds a shape yet. `HostAdmin.reconcileEntityGrantShapes` runs the same reconcile on demand. It works in passes of 500 holders per scope transaction, so a large scope is never held in one long transaction.
  - A key revoked from that person on that entity is never granted back, and a key dropped from the shape is never removed. Someone who was `ctx.grant`ed one key of the shape is not a holder and is not topped up.
  - People granted before markers existed are found by provenance, never by which keys they hold. Declare `holder` on the shape: `'self'` when the entity id is the principal id, or `{ table, idColumn, principalColumn }` when your own table names the record's principal. The reconcile then marks each person on their own record when they hold a key of the shape there. A grant delegated on someone else's record is never marked. A bootstrap shape without `holder` gets no backfill: only people given it with the shape grant from then on are holders. The backfill runs in the same bounded passes as the top-up.
  - `batch` must be an integer from 1 to 5000. Anything else is refused with `validation_failed`.
  - Each person topped up is an `entity.grants-topped-up` event on the entity: `{ entity, principal, added }`, written by `@substrat-run/kernel`, with no operation and no authorization. The admin log records `grantEntityShape`, and `reconcileEntityGrantShapes` when a reconcile changed anything.
  - **`ctx.revoke` now tombstones instead of deleting** (K-21). The row stays with `revoked_at` set, the checker skips it, and it stays readable as evidence. `ctx.grant` over a tombstone grants again. A module that counted `_substrat_tuples` rows to answer "is this shared" must add `revoked_at IS NULL`. A scope's dump keeps revoked grants, so it grows by one row per revoke.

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

- ced5130: A vertical can mint a shareable provider connect link (connections.md §3.5.4). `requestConnectUrl` serves the person in front of the vertical, who clicks within fifteen minutes. A bookkeeping bureau also has to get each client company's own Fortnox administrator to approve, and that person opens a mailed link days later with no account anywhere.

  - `mintConnectLink`, `listConnectLinks` and `revokeConnectLink` (vertical-host) call the new `/internal/connections/connect-links`, `…/list` and `…/revoke` relays, behind the vertical's own `ctx.check` as for `requestConnectUrl`. A link lives 7 days by default and 30 at most. The 15-minute limit on `requestConnectUrl` is unchanged.
  - The link is a row the platform holds in the directory, `_substrat_connect_links`, beside the connections. The consent callback spends it before storing the credential, so it connects once. Revoking it stops the URL working. If the store fails, the link is put back so it can be opened again. List and revoke name links by id: `listConnectLinks` takes the `linkIds` your mints returned (1 to 100) and answers only those that belong to the calling scope, so keep each link's id on your own row.
  - `HostAdmin` gains `mintConnectLink`, `getConnectLink`, `listConnectLinks`, `revokeConnectLink`, `consumeConnectLink` and `restoreConnectLink`. Both adapters run the kernel's shared statements over the kernel's `CONNECT_LINKS_DDL`, and `connectLinkContractSuite` (contract-tests) holds each adapter to them. Every change to a link is written to the admin log, in the same transaction as the change. `listConnectLinks` accepts an `ids` filter.
  - `ConnectStateClaim` (kernel) has an optional `linkId`. A claim with a malformed one fails verification.
  - The control-plane API adds tenant routes under `/tenants/:t/connect-links` (list, read, consume, restore, revoke). A tenant credential can reach them.

### Patch Changes

- 13a2067: A key dropped from a declared entity-grant shape can now be taken back from the people who already hold it (#2082). Until now the reconcile only added keys: a key removed from a bootstrap shape stayed with every existing holder, while `PERMISSIONS.md` showed the shape without it.

  - To take a key back, list it in the shape's `retired` in `ENTITY_GRANTS`, for example `{ entityType: 'employee', permissions: [...], bootstrap: true, retired: ['expense:submit'] }`. At the next reconcile, every person holding the shape on an entity of that type has that key's row there tombstoned (K-21, never deleted). It runs once per scope, in the reconcile's existing bounded passes and transactions, and each person it touches gets one kernel-authored `entity.grants-retired` event on the entity: `{ entity, principal, removed }`. `HostAdmin.reconcileEntityGrantShapes` now returns `{ toppedUp, retired }`.
  - **One tuple is one authority.** A direct `ctx.grant` of the same key to the same person on the same entity is the same row, so it is taken back too. The key held any other way stays: through a role, a grant on a parent, a grant on another entity, or by someone who is not a holder of the shape.
  - **Putting a key back reaches only new holders.** After a retirement, a key returned to `permissions` reaches only people given the shape from then on. The top-up never grants a tombstoned key again, and a retirement leaves a tombstone. Returning the key does end that retirement, so a later release can retire it again.
  - `retired` is allowed only on a bootstrap shape, never for a key the shape still grants, and never twice. Both `definePermissions`' registry and the push refuse anything else. It appears in the pushed permission registry, so declaring it moves that vertical's permission digest and needs a promote acknowledgement. A vertical that retires nothing keeps its digest.
  - The promote diff (dashboard, console and `substrat promote`) shows each retired key as "existing holders lose K, including any direct grant of K on the same entity". It shows a key dropped without retiring it as "existing holders keep K". `PERMISSIONS.md` §4 gains a column for retired keys, only in a vertical that declares one.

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
  - @substrat-run/model-providers@0.5.30

## 0.139.0

### Minor Changes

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
  - @substrat-run/model-providers@0.5.29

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

- d08b9b1: A declared lifecycle can now be counted on a clock. `readOperationSeries` answers how many calls made each lifecycle move per time bucket, such as how many orders were closed in each half hour, from the outbox with no new write path. A call that emitted several events about one record counts once.

  The dashboard picks the moves from the running version's declared lifecycles. It keeps an operation only when every place the declaration names it is an edge into the same state. Such an operation's calls are always that move, so the count is exact; an operation that is also merely allowed somewhere is left out.

  The read covers at most seven days and answers in one aggregate statement over the outbox's primary key, with no new index. It is exposed as the `operationSeries` platform read, through the vertical's new `/internal/operation-series` route and the control plane's `operation-series` route, and logged like every other scope read with the window and entity types only. A vertical serves the read once it is pushed on this release. `ulidFloor` joins `ulidCeiling` in the kernel.

- bc6cc57: Requests are rate limited per credential and per client address, within one app install (#130).

  The router counts every request to a hosted vertical before dispatching it. Over a budget, the answer is a `429` `application/problem+json` with `code: "rate_limited"`, `retryAfter`, and the `Retry-After`, `RateLimit` and `RateLimit-Policy` headers. Every key begins with the install's tenant and scope, so one tenant's traffic never draws on another's budget. A credential is a bearer token, else a session cookie, else the client address, and it is only ever kept as a truncated SHA-256 digest. A limiter that fails lets the request through and logs a line. A refusal carries a refusal-only CORS policy (the requesting origin reflected, with credentials, and the rate-limit headers exposed) so a cross-origin page can read it, and a preflight is never counted. The client address is counted first, and a request it refuses is never counted against a credential.

  - **contracts**: `rate-limit.ts`. It holds the `RateLimiter` seam (the shape of Cloudflare's rate-limit binding), `DEFAULT_RATE_LIMITS` (1200 a minute per credential, 6000 per address), `parseRateLimits`, `rateLimitKey`, `isSessionCookie`, `evaluateRateLimits` (the one decision both hosts make: the refusal to answer, the `RateLimit-Policy` value, and the fields of a fail-open log line), and the header names with `RATE_LIMIT_EXPOSED_HEADERS`. `rate_limited` joins `DOCUMENTED_ERROR_CODES`, so every operation in an emitted OpenAPI document now lists a `429` (`RateLimited`) together with its headers.
  - **vertical-host**: `rateLimit({ nodeOf, clientIp, limits, limiters })`, the same check as Hono middleware for a node host with no router in front. It counts with `memoryRateLimiter` by default, so its budgets hold within one process; that counter holds at most `MEMORY_RATE_LIMITER_MAX_KEYS` (50 000) windows, sweeping expired ones and then evicting the oldest.

- 921dfa3: Every `HostAdmin` refusal now carries its error code from the place it is thrown (#113), and the control plane no longer guesses a code from the message. The last fourteen message patterns in `control-plane-api`'s `mapError` are gone, so an untyped throw is always the generic 500.

  - Typed on both adapters: unknown tenant (`not_found`), tenant, org and scope slug already taken, an illegal scope transition, provisioning under an unknown or non-active tenant, an identity pool or vertical re-registered differently, a promotion that needs its permission or migration change acknowledged (`conflict`), an unknown table in the introspection read (`not_found`), the SQL console's read-only refusals (`validation_failed`, from the kernel's gate), and the scope-access gate (`conflict` for a tenant or scope that is not active, `not_found` for a scope with no tenant record). The sentences are unchanged.
  - Refusals the control plane used to answer with the generic 500 now answer their own code. These are: `setTenantStatus(…, 'reaped')` (`validation_failed`); reaping a tenant that is not deleting, or a scope that is not archived or still resolves a hostname; a hostname bound elsewhere; linking into an unregistered or foreign pool; a scope that is not migratable; and reading a reaped scope (all `conflict`). Deleting a primary as a snapshot, and enumerating tenants of a tenant-bound pool, are `forbidden`. An unknown hostname, org, identity pool or system-door module is `not_found`.
  - A refusal raised inside a Durable Object reaches the coordinator with its code. `ControlPlaneDO.reply` and the ScopeDO's `introspectTableReply`, `introspectQueryReply` and `applyProjectionReply` answer a failure as data, and the coordinator rethrows it typed. The original methods still throw, for a coordinator from before this change. The scope-gate and transition refusal records now carry a code on every refusal except a failed migration.
  - **Status changes on a vertical's own surface.** The control plane's statuses do not change. A scope-gate refusal (a tenant or scope that is not active, a scope with no tenant record) now carries a `reason` (`SCOPE_GATE_REASONS`: `scope_not_active`, `scope_unrecorded`). The control plane still answers it as itself (`409` / `404`, naming the status, now with that `reason`). A vertical answers it the way the router answers a hostname with no serving scope, whatever a vertical-supplied mapper decides: `404 not_found`, detail `NO_APPLICATION_DETAIL` ("No application is configured for this hostname."). Before, it was the caller's `400`, or whatever the vertical's own `onError` picked. A request that races a suspension can no longer be told apart from one the router refused. A CP-less vertical's delegated table read answers `404` for an unknown table, where it answered `400`, and the control plane relays that `404`. `vertical-host` drops its `applyProjection refused` pattern, now that the refusal arrives typed. `not_found` may now carry a `reason` extension, as `conflict` and `forbidden` already do.

### Patch Changes

- f33b1c3: The peer kill switch (`revokeFromPeer`) is now kept like the schedule kill switch: recorded outside the scope, put back by every carry, held through a point-in-time rewind, and able to switch off a peer whose only authority is tenant-wide.

  **The switch is recorded in the directory.** `revokeFromPeer` and `restoreToPeer` write the directory's record of the peer's position before the scope moves, as `revokeFromSystem` does, in a new `_substrat_peer_switches` table. The record is backfilled once from the admin log, so peers switched off before this release are recorded too. A move that returns nothing to switch takes it back.

  **Every carry puts it back.** `HostAdmin.reassertSystemSwitches` now re-asserts the recorded-off peers after the modules. It is audited as `reassertPeerSwitch`, and each entry in its answer names `vertical` instead of `moduleId`. A hosted provision, reconcile or restore also carries the peers (`switchedOffPeers`, `tenantHeldPeers`), so the deployment switches them back off in the same unit that seats their grants again. A deployment built before this ignores those fields, and the re-assert after the call switches the peers off instead. `HostAdmin.peerSwitchCarry` is the platform's read for this.

  **A rewind holds a switched-off peer.** A point-in-time rewind to before a peer was switched off used to bring the peer's grants back with no switch, so it was admitted again. The rewind now holds the scope's off peers beside its off modules. Every peer entry checks the hold after the scope's own state and is pinned to the scope instance it read: an invoke through `getVerticalScope`, a delivery, `peerCovers`, and a producer's export read for that consumer. While a peer is held, an invoke is refused with `forbidden`, a delivery pauses its edge, and the coverage and export reads answer that the peer holds nothing. The hold ends when the switch moves again on the rewound scope: an operator's ON, or the next reconcile's re-assert. A door now also checks the hold for a subject the scope reports as `ungranted`, because a subject with only tenant-wide authority comes back from a rewind with no row on the scope. The scope refuses a peer call that carries no pin, as it already did for a module call.

  **A peer with only tenant-wide authority can be switched off.** `revokeFromPeer` used to answer `not_found` when the scope held no grant for the peer. Now the switch asks the directory whether the tenant holds a live tenant-wide `vertical:` grant. If it does, OFF writes the scope's switch, and `restoreToPeer` takes it back. For a hosted scope, the platform sends `tenantHeld` with `/internal/peer-switch`, and `peerSwitchLocal` takes it as `opts.tenantHeld`. A deployment built before this ignores the field and answers `not_found`, as before.

  **Two overlapping switch calls end where the newer one put them.** A switch call writes the directory's record, then moves the scope, and the two steps are not one unit. So two calls on the same module or peer could interleave and leave the record saying one position while the scope held the other. A later restore then put the scope back on the record's position, against the operator's newer call. Each call's operation id now fences both steps. The directory refuses a record write from a call older than the one it holds. The scope keeps the newest call it applied per subject, in a new `_substrat_switch_fences` table, and refuses an older move: the answer carries `superseded: true` and nothing is written. The operator's call then fails with `conflict`, and the record and the scope agree on the newer call. Re-asserts and in-unit carries move under the fence of the call the record holds (`switchFences` on the carry routes, `fence` on `/internal/system-switch` and `/internal/peer-switch`), so a scope a newer call has moved stays as that call put it. Before a switch call records or moves anything on a hosted scope, the platform asks the deployment serving it whether it honours the fence (`GET /internal/switch-fence`, behind the platform secret; `VerticalClient.switchFence`; `fenceSupported` on both switch delegations; a host advertises it with `switchFenced`). A deployment built before this answers 404, and the call fails with `precondition_failed` (redeploy the vertical) with nothing recorded and nothing moved. A move must still be answered `fenced: true`, and for a tenant-held module's OFF `deniesTenantGrants`. If one is not (the deployment rolled back between the check and the move), the call fails with `precondition_failed`, and nothing is put back: an unfenced move to undo it could undo a newer call's switch. A re-assert against an older deployment fails, so a reconcile records no receipt for that scope until it is redeployed. An ON now always writes the directory's record, even for a subject that was never switched off, so its fence is never behind the scope's. The record write is also a write-ahead intent: in the same directory transaction, it marks the subject owed a re-assert and clears the scope's reconcile receipt. The mark is cleared only when the scope confirms the move under that call's fence, and the receipt is not written while any mark remains on the scope. So a move that throws (it is retried once), loses its answer, or is followed by a directory failure leaves the mark in place. The sweep then reconciles the scope, and its re-assert sends a fenced move to the record's position for every owed subject, in either direction, even one that already reads that position. Otherwise a record of ON still never turns anything on. Each switched scope costs one extra reconcile on the next sweep.

  **Kernel API.** The record functions take the switch's kind (`'system'` or `'peer'`), and the module-only names are gone: `recordSwitchedOff` and `recordSwitchedOn` (were `recordSystemSwitchedOff` and `recordSystemSwitchedOn`), `restoreSwitchRecord`, `switchRecordsOf`, `switchedOffOf`, `tenantHoldsGrant`, `switchesTableExists`, `dumpCarriesSwitches` and `forgetSwitchesOf`. `moveSwitch` moves either kind, and `switchRecordedOff` takes `verticals` and `tenantHeldVerticals`. `switchedOffInUnit` also accepts a peer's entry. `SWITCH_FENCES_DDL`, `SWITCH_OWED_DDL`, `switchFencesOf`, `switchRecordStatesOf` (each row's position and fence in one read, which every move to the record uses), `recordWriteSuperseded`, `switchSupersededMessage`, `markSwitchOwed`, `switchesOwedOf`, `clearSwitchOwed`, `scopeOwesSwitch` and `reassertOnRow` are new; a switch outcome may carry `superseded` and `fenced`; and `moveSwitch` / `switchSubjectGrants` take a `fence`.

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
  - @substrat-run/model-providers@0.5.28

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

- Updated dependencies [7559e1a]
- Updated dependencies [21055d5]
- Updated dependencies [b641075]
- Updated dependencies [7adf5c7]
- Updated dependencies [1c411fc]
- Updated dependencies [fcb587d]
  - @substrat-run/contracts@0.137.0
  - @substrat-run/kernel@0.137.0
  - @substrat-run/model-providers@0.5.27

## 0.136.0

### Minor Changes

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
  - @substrat-run/model-providers@0.5.26

## 0.135.0

### Minor Changes

- 1dca2da: An operator can now read the capabilities a scope has minted. `HostAdmin.listCapabilities` returns the directory `ctx.capabilities.list` reads from inside a module, newest first: for each link share or claim link, what it may do (its entity, keys and operation allowlist, or the principal a claim link yields), who minted and revoked it, when it expires and how often it has been used. Live capabilities are listed unless you ask for `includeRevoked`, and you can narrow to one entity. The read is paged: pass the previous page's `nextCursor` as `cursor`, and `nextCursor` is set only when more records follow, so a scope with hundreds of links can be read to the end. A record never carries a secret or a hash. The control plane serves it at `GET /tenants/:t/scopes/:s/capabilities`, to staff only, and reads a hosted scope's directory through the vertical's own `/internal/capabilities`. `ControlPlaneStaffClient.listCapabilities` calls it, and the console's scope page has a Capabilities card. `capabilityStatus` in contracts names a record's standing (live, used up, expired, revoked).

### Patch Changes

- Updated dependencies [8267b83]
- Updated dependencies [1dca2da]
- Updated dependencies [3328549]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/kernel@0.135.0
  - @substrat-run/contracts@0.135.0
  - @substrat-run/model-providers@0.5.25

## 0.134.0

### Patch Changes

- Updated dependencies [176fe60]
- Updated dependencies [4347933]
- Updated dependencies [4347933]
- Updated dependencies [1addd27]
- Updated dependencies [560eec4]
  - @substrat-run/kernel@0.134.0
  - @substrat-run/contracts@0.134.0
  - @substrat-run/model-providers@0.5.24

## 0.133.0

### Patch Changes

- Updated dependencies [8a32578]
- Updated dependencies [c74c091]
- Updated dependencies [a08c42e]
- Updated dependencies [a128e65]
  - @substrat-run/kernel@0.133.0
  - @substrat-run/contracts@0.133.0
  - @substrat-run/model-providers@0.5.23

## 0.132.1

### Patch Changes

- a2f02b1: Record each newly applied scope migration's duration and number of SQLite data rows changed. Both adapters preserve null metrics for migrations that ran before recording began, and the control plane carries the new values to the dashboard's schema history.
- Updated dependencies [a2f02b1]
  - @substrat-run/kernel@0.132.1
  - @substrat-run/contracts@0.132.1

## 0.132.0

### Minor Changes

- 56952c5: Pass the tenant ID through the control plane's delete-scope request to `onDeleteScope`, so a vertical can remove a deleted scope from a tenant-specific registry. The vertical route still accepts older requests without a tenant ID; hooks receive `undefined` for those requests. `VerticalClient.deleteScope` callers now provide both IDs.

### Patch Changes

- @substrat-run/contracts@0.132.0
- @substrat-run/kernel@0.132.0
- @substrat-run/model-providers@0.5.22

## 0.131.0

### Patch Changes

- Updated dependencies [012b2c8]
- Updated dependencies [56091f8]
- Updated dependencies [e5c21fc]
  - @substrat-run/contracts@0.131.0
  - @substrat-run/kernel@0.131.0
  - @substrat-run/model-providers@0.5.21

## 0.130.1

### Patch Changes

- 21828a4: Calls through the MCP endpoint are now walked for field coverage too, by the same walk and under the same switch as a mounted route, so a field that only an MCP client reads no longer looks unread. Each tool call also resets the invocation record's `outputFields` with the rest of its per-call state, so one call's report cannot ride another's line. The switch stays off unless the platform arms it, and unarmed nothing about a tool call changes.
  - @substrat-run/contracts@0.130.1
  - @substrat-run/kernel@0.130.1

## 0.130.0

### Minor Changes

- b53ecff: The vertical host can now record which of an operation's declared output fields each response actually carried, the observed half of field coverage. It is off by default and nothing turns it on yet, so a request costs and returns exactly what it did before. When the platform arms it, each mounted operation's response is checked against the field names its `output` declares: top-level fields only, the first entry of a list or paged read, at most 200 names. The result is written to the invocation record and its log line as `outputFields: { present, empty, absent }`. A field that comes back `null` counts as `empty` rather than as returned, so a column that is always null does not look used. Only declared field names are recorded. A value never is, and neither is a response key the declaration does not name.

  Known gap: calls through the MCP endpoint are not walked yet, so a field that only an MCP client reads looks unread.

  A declared environment variable can no longer use a name starting with `SUBSTRAT_`. That namespace is the platform's, and a key there could have switched on a platform setting from a vertical's own settings form. The deploy check already refused the prefix for bindings.

### Patch Changes

- Updated dependencies [65a0690]
- Updated dependencies [b53ecff]
- Updated dependencies [8236531]
  - @substrat-run/kernel@0.130.0
  - @substrat-run/contracts@0.130.0
  - @substrat-run/model-providers@0.5.20

## 0.129.0

### Patch Changes

- Updated dependencies [b213bfc]
  - @substrat-run/contracts@0.129.0
  - @substrat-run/kernel@0.129.0
  - @substrat-run/model-providers@0.5.19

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

### Patch Changes

- Updated dependencies [260fb5a]
- Updated dependencies [4a53af7]
- Updated dependencies [4ba2a52]
- Updated dependencies [f79e8ba]
- Updated dependencies [ba75c81]
  - @substrat-run/contracts@0.128.0
  - @substrat-run/kernel@0.128.0
  - @substrat-run/model-providers@0.5.18

## 0.127.0

### Patch Changes

- b6248b0: Every deployed vertical is now stamped by the platform. At upload, the control plane puts its own entry module in front of the vertical's bundle and wraps the default export with the kernel's new `withInvocationLog`, so each request writes its invocation line whether or not the vertical mounted `invocationLog`. The middleware still works and now steps aside when the platform has already stamped the request, so a request is logged once either way. A bundle built on an older kernel that writes the line itself is uploaded unwrapped. Operation routes and MCP tools read the platform's stamp when no middleware is mounted.
- Updated dependencies [2f1e5f5]
- Updated dependencies [b6248b0]
  - @substrat-run/kernel@0.127.0
  - @substrat-run/contracts@0.127.0
  - @substrat-run/model-providers@0.5.17

## 0.126.0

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
  - @substrat-run/model-providers@0.5.16

## 0.125.0

### Minor Changes

- 9ebacee: `mountLiveReads(app, { live, subscriber })` in `@substrat-run/vertical-host` mounts a vertical's live-read route, `GET /api/live` (#1859). A request that is not a WebSocket upgrade gets `426` with `x-substrat-live: not-an-upgrade`. It refuses a handshake whose `Origin` is not the request's own origin with `403`, before the host is asked or `subscriber` is called. A handshake with no `Origin` goes through. On a host with no `liveReads` (the pure SQLite host) it answers `501` with `x-substrat-live: poll`. `subscriber` resolves the caller from the vertical's own session, and `null` is `401`. `path` moves the route. `LIVE_MODE_HEADER`, the `LiveRefusal` type and `isUpgradeRequest` are now exported from `@substrat-run/kernel`; `@substrat-run/adapter-cloudflare` takes them from there, and its own names and values are unchanged.

### Patch Changes

- Updated dependencies [e8d4860]
- Updated dependencies [9ebacee]
  - @substrat-run/contracts@0.125.0
  - @substrat-run/kernel@0.125.0
  - @substrat-run/model-providers@0.5.15

## 0.124.0

### Minor Changes

- 931b8d6: The invocation log line is now a per-request record (#1746). Alongside tenant, scope, status and duration it carries the request's level, the operation that ran, the kernel problem code of a failed call, which kind of subject it ran as, the version that served it, and the event types and entities the operation itself emitted. Every field is additive; an unfilled one is `null`, never a guess.

  Two kernel surfaces make that possible. `ScopeStub.subjectKind` names the kind of subject a stub acts as (`principal`, `connection`, `system`, `capability`, `vertical`), decided by the door that minted it. `InvokeOptions.onEmitted` reports, after a commit, the events the operation emitted — not its consumers', not a rolled-back sub-transaction's, and nothing for a failed call or an idempotent replay. Both adapters pass the new `emittedReportContractSuite`.

  MCP tool calls now fill in the same record and stamp their events with the invocation id, as HTTP operations already did. A vertical picks all of this up by updating its Substrat packages and re-pushing; no code change is needed.

### Patch Changes

- Updated dependencies [90d0f02]
- Updated dependencies [02942e0]
- Updated dependencies [931b8d6]
- Updated dependencies [558f103]
- Updated dependencies [45421e8]
  - @substrat-run/kernel@0.124.0
  - @substrat-run/contracts@0.124.0
  - @substrat-run/model-providers@0.5.14

## 0.123.0

### Minor Changes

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
  - @substrat-run/model-providers@0.5.13

## 0.122.1

### Patch Changes

- @substrat-run/contracts@0.122.1
- @substrat-run/kernel@0.122.1

## 0.122.0

### Patch Changes

- Updated dependencies [0803833]
- Updated dependencies [1e326dd]
- Updated dependencies [3a3338d]
  - @substrat-run/contracts@0.122.0
  - @substrat-run/kernel@0.122.0
  - @substrat-run/model-providers@0.5.12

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

### Patch Changes

- Updated dependencies [a235648]
- Updated dependencies [6fc9950]
- Updated dependencies [48fea30]
- Updated dependencies [a6f4db1]
- Updated dependencies [45b927e]
  - @substrat-run/contracts@0.121.0
  - @substrat-run/kernel@0.121.0
  - @substrat-run/model-providers@0.5.11

## 0.120.0

### Patch Changes

- Updated dependencies [1de077d]
  - @substrat-run/kernel@0.120.0
  - @substrat-run/contracts@0.120.0
  - @substrat-run/model-providers@0.5.10

## 0.119.0

### Minor Changes

- bc6a6bb: A link share of a folder or a document can now deliver the files under it.

  `ScopeHost.getCapabilityAttachments(sessionToken, tenantId, scopeId)` is the attachment surface for a capability session, the counterpart of `getConnectorAttachments`. It is optional, so an adapter built before it still satisfies the interface. Both adapters implement it:

  - **Reads** (`list`, `open`) check the attachment target's `readPermission` on the file's entity, as `{ capability }`, through the same checker an invoke uses. That checks the capability's keys and its entity subtree, and re-checks that its minter can still read. The session is resolved again on every call, so a revoke or an expiry refuses the next download. A read never takes a use.
  - **Writes** (`upload`, `remove`) are refused, even when the capability carries the write key, and the refusal is recorded in the denial log against the capability. No bytes reach the blob store. The refusal is the kernel's `capabilityAttachmentWriteRefused`.
  - **A capability minted with `operations` can't read attachments.** No attachment verb is an operation it could have listed, so those reads are refused as `forbidden`.

  `@substrat-run/vertical-host` adds `mountLinkShareDownload` (`GET /api/capability/attachments/:attachmentId`) and `linkShareAttachments`. Both use `linkShareStub`'s precedence: the `sb_capability` cookie first, then the signed-in visitor. A host without `getCapabilityAttachments` refuses a request carrying the cookie instead of answering as the visitor. The download is sent `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` and a `sandbox` content security policy, always as `Content-Disposition: attachment` (`attachmentDisposition`).

  `@substrat-run/contract-tests` adds `capabilityAttachmentContractSuite`, and its capability fixture now declares attachment targets on `doc` and `folder`.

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

- bd5c543: One browser can now hold several link shares at once. Before, opening a second link replaced the first.

  Each exchange sets its own cookie, `sb_capability_<capabilityId>`, with the same `HttpOnly`, `SameSite=Lax`, `Path=/` and `Secure` attributes as before. A page that holds several links names the one a call acts as with the `capabilityId` the exchange returned. It goes in the `X-Substrat-Capability` header (`CAPABILITY_HEADER`), or in `?capability=<id>` on a plain link such as a download. `linkShareStub`, `linkShareAttachments` and `mountLinkShareDownload` all use that selection, and a capability still wins over a signed-in visitor.

  - A request naming a link the browser doesn't hold is refused as `unauthenticated`, the same as a revoked link. It never falls back to another link or to the signed-in visitor. The session behind a name always acts as its own capability, so a link to one entity can't act on another.
  - A request naming no link acts as the most recently opened one, as the single cookie did. A `sb_capability` cookie set before this release keeps working until it expires. The next exchange deletes it.
  - A browser holds at most `CAPABILITY_SESSIONS_MAX` (8) links. Opening one more evicts the one exchanged longest ago.
  - `clearCapabilitySession(c, { capabilityId })` forgets one link and keeps the others. With no link named, it forgets them all. A string second argument is still read as the cookie name.
  - New exports: `capabilitySessionsOf`, `namedCapabilityOf`, `CAPABILITY_HEADER`, `CAPABILITY_QUERY` and `CAPABILITY_SESSIONS_MAX`.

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

- b2cbdf8: The MCP endpoint no longer refuses `initialize` when the client proposes a protocol revision newer than the ones it speaks. On the handshake the `MCP-Protocol-Version` header is a proposal: the server answers with its own latest revision, and an unauthenticated client now gets the 401 challenge that starts sign-in instead of a 400. Every later request is still refused if it pins a revision the server does not speak.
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
  - @substrat-run/model-providers@0.5.9

## 0.118.0

### Patch Changes

- Updated dependencies [030fafd]
- Updated dependencies [56a931b]
- Updated dependencies [429cc84]
  - @substrat-run/contracts@0.118.0
  - @substrat-run/kernel@0.118.0
  - @substrat-run/model-providers@0.5.8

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

### Patch Changes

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
  - @substrat-run/model-providers@0.5.7

## 0.116.0

### Minor Changes

- e99332e: `redrainEvents` can now answer how many rows a window holds without reopening any of them: `countOnly: true` on its input, absent everywhere else, so the verb behaves exactly as before for every caller that does not ask. The count is UNBOUNDED where the reopen is batched at `REDRAIN_BATCH` — an aggregate materialises no rows, so it answers for the whole window in one call rather than the first batch of it.

  A count leaves an **access-log** row, because it is a `HostAdmin` read and K-24 takes all reads rather than a chosen subset — the window it named and the number it found, so "who counted this tenant's outbox" has an answer. What it writes no row in is the **admin** log: those two receipts exist because a reopen is a second egress of a tenant's payloads, and a row claiming a redrain on a scope that was only counted would be a false statement in the log that is the evidence.

  The transport keeps the two apart by PATH rather than by a flag, at both hops where the peer is deployed on its own clock: `POST /tenants/:tenantId/scopes/:scopeId/redrain-count` on the control plane and `POST /internal/redrain-count` on a vertical. A `countOnly` field on the existing routes would be stripped by an older deployment's Zod boundary, which would then reopen the window and answer with a number shaped exactly like the count that was asked for. A path it does not serve refuses instead, with the rows untouched.

  `pnpm lake:redrain --drained-before=… --dry-run` therefore prints real per-scope totals and a fleet total, in place of the paragraph saying it could not know (#1545).

### Patch Changes

- Updated dependencies [e22db55]
- Updated dependencies [a67c59b]
- Updated dependencies [45d2f15]
- Updated dependencies [e99332e]
- Updated dependencies [1c55458]
- Updated dependencies [0b993ff]
  - @substrat-run/contracts@0.116.0
  - @substrat-run/kernel@0.116.0
  - @substrat-run/model-providers@0.5.6

## 0.115.0

### Patch Changes

- Updated dependencies [1a6fe4d]
  - @substrat-run/contracts@0.115.0
  - @substrat-run/kernel@0.115.0
  - @substrat-run/model-providers@0.5.5

## 0.114.0

### Minor Changes

- f58aa74: An app's **Flow** view now lists **deliveries that gave up**: every event a handler failed on and will not retry, newest first, with the record it was about, the handler that failed, how many times it ran and the error it threw.

  Before, you could only see a failed delivery by opening the event that caused it, so you had to already know which record to look at. A handler inside your app doesn't retry, so a single failure is final, and these are the rows that need someone. Deliveries that are still being retried aren't listed. If the list can't be read, the view says so; it doesn't show an empty list that looks like nothing went wrong.

  For platform code, `readDeadLetters` in the kernel is the read behind it: paged, with no payloads. Both hosts expose it as `deadLetters`. The vertical host serves it on `/internal/dead-letters`, and the control plane serves it on `/tenants/:t/scopes/:s/dead-letters`, where each read leaves an access-log row like the other event reads.

### Patch Changes

- Updated dependencies [f58aa74]
  - @substrat-run/contracts@0.114.0
  - @substrat-run/kernel@0.114.0
  - @substrat-run/model-providers@0.5.4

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
  - @substrat-run/model-providers@0.5.3

## 0.112.0

### Minor Changes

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

- Updated dependencies [c697b15]
- Updated dependencies [db6a96f]
- Updated dependencies [221f94a]
- Updated dependencies [f4d12b7]
  - @substrat-run/contracts@0.112.0
  - @substrat-run/kernel@0.112.0
  - @substrat-run/model-providers@0.5.2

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
  - @substrat-run/model-providers@0.5.1

## 0.110.0

### Patch Changes

- Updated dependencies [a195037]
- Updated dependencies [8758949]
- Updated dependencies [d05689d]
- Updated dependencies [0257dbd]
- Updated dependencies [cb88aa1]
- Updated dependencies [d8a9873]
  - @substrat-run/contracts@0.110.0
  - @substrat-run/kernel@0.110.0
  - @substrat-run/model-providers@0.5.0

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

### Patch Changes

- Updated dependencies [7aa3ea5]
- Updated dependencies [1e175ce]
- Updated dependencies [4fc7db2]
- Updated dependencies [62f4e87]
  - @substrat-run/contracts@0.109.0
  - @substrat-run/kernel@0.109.0
  - @substrat-run/model-providers@0.4.12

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

- Updated dependencies [5e80e5f]
- Updated dependencies [5cf7ae4]
- Updated dependencies [44b53e4]
  - @substrat-run/kernel@0.108.0
  - @substrat-run/contracts@0.108.0
  - @substrat-run/model-providers@0.4.11

## 0.107.0

### Patch Changes

- Updated dependencies [bf9490a]
- Updated dependencies [4a6c4c3]
  - @substrat-run/kernel@0.107.0
  - @substrat-run/contracts@0.107.0
  - @substrat-run/model-providers@0.4.10

## 0.106.0

### Patch Changes

- Updated dependencies [2956182]
  - @substrat-run/kernel@0.106.0
  - @substrat-run/contracts@0.106.0
  - @substrat-run/model-providers@0.4.9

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
  - @substrat-run/model-providers@0.4.8

## 0.104.0

### Patch Changes

- Updated dependencies [dd999a9]
  - @substrat-run/contracts@0.104.0
  - @substrat-run/kernel@0.104.0
  - @substrat-run/model-providers@0.4.7

## 0.103.0

### Minor Changes

- adf6bfb: A vertical can start a provider consent round for its own user (connections.md §3.5.3). The credential relay only serves a provider whose credential the tenant admin already holds; one that mints a credential at the end of a browser consent round could be connected from the dashboard alone, which is no use to a bookkeeping bureau whose staff work in the vertical, connect a client company most weeks, and have no dashboard account.

  `requestConnectUrl` (vertical-host) POSTs the new `/internal/connections/connect-url` relay behind the vertical's own `ctx.check`, and gets back a URL to redirect its user to. Consent, exchange, sealing and the upsert all stay on the platform origin that owns the provider's one registered `redirect_uri` — the vertical never sees the client credentials, the code, or the token. The connection is stamped `createdBy` the authorizing tenant principal, the vertical is re-derived from the directory rather than taken from the caller, and a `returnUrl` must be a hostname the calling scope is bound to. `signConnectState` / `verifyConnectState` (kernel) are the signed state the minting and verifying workers share.

### Patch Changes

- Updated dependencies [dc9995c]
- Updated dependencies [dcde11e]
- Updated dependencies [adf6bfb]
  - @substrat-run/contracts@0.103.0
  - @substrat-run/kernel@0.103.0
  - @substrat-run/model-providers@0.4.6

## 0.102.0

### Patch Changes

- Updated dependencies [46051ee]
- Updated dependencies [e7115b2]
- Updated dependencies [3e67ebe]
  - @substrat-run/kernel@0.102.0
  - @substrat-run/contracts@0.102.0
  - @substrat-run/model-providers@0.4.5

## 0.101.0

### Patch Changes

- Updated dependencies [b61c4d5]
- Updated dependencies [306b893]
  - @substrat-run/contracts@0.101.0
  - @substrat-run/kernel@0.101.0
  - @substrat-run/model-providers@0.4.4

## 0.100.0

### Patch Changes

- Updated dependencies [0cd3055]
- Updated dependencies [4b159da]
- Updated dependencies [d1a5a58]
- Updated dependencies [8912fb8]
- Updated dependencies [6b3e466]
  - @substrat-run/contracts@0.100.0
  - @substrat-run/kernel@0.100.0
  - @substrat-run/model-providers@0.4.3

## 0.99.0

### Patch Changes

- Updated dependencies [e398034]
- Updated dependencies [28a82c0]
- Updated dependencies [d124e9a]
- Updated dependencies [8e29866]
- Updated dependencies [02793d9]
  - @substrat-run/contracts@0.99.0
  - @substrat-run/kernel@0.99.0
  - @substrat-run/model-providers@0.4.2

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
  - @substrat-run/model-providers@0.4.1

## 0.97.0

### Minor Changes

- 9fcfebc: A vertical now serves an MCP endpoint, and writes nothing to get it. `mountOperations` renders the operations it is already mounting a third way — REST, OpenAPI, and now one MCP tool per operation at `${basePath}/mcp` — dispatching through the same `resolveStub` and the same permission checks. `http` is the declaration: an operation that faces the network is a tool, one that does not is not, and there is no `mcp: true` to restate a fact the route already carries. Descriptions come from `summary`, input schemas from the declared Zod object, and read-only/destructive hints from the method.

  It defaults on because it adds no reachability: every tool is a route that already existed, behind the same bearer verification and the same `assertAllowed(ctx.check(…))`. What that buys is a split a hand-rolled server usually gets wrong — authentication stays transport-level, so an anonymous call is an HTTP 401 that starts a client's authorization flow, while authorization is in-band, so a refused permission is a readable tool error the agent can work around rather than a broken session. A paged read's tool schema names `limit`/`cursor`/`order`/`sort` explicitly, since an MCP call has no query string to carry them and a list that looks unpaged is read as a whole table.

  The one knob is optional and per operation: `mcp: false` keeps a machine-facing route — a connector's return path, a relay's ingest, a widget service's surface — out of the tool list, and `mcp: { description }` says more than an API-document summary where tool selection needs it. A new vertical writes neither. `mountOperations(…, { mcp: false })` turns the endpoint off entirely.

  The endpoint also publishes RFC 9728 protected-resource metadata, so a client that gets a 401 can find out where to authenticate instead of being handed a token by hand: the challenge names a `.well-known/oauth-protected-resource` document, and the document names the issuer. That one fact cannot be derived — a hosted vertical's issuer is per-scope configuration, one serving script answering for many installs — so it is the single line of wiring, resolved per request, and `authorizationServersOf` in `@substrat-run/vertical-auth` builds it from an instance's resolved config. Omit it and the endpoint still works with a bare `Bearer` challenge; a challenge is never pointed at a document that is not served. Client registration stays out: how a client gets a `client_id` is the authorization server's question, not a resource server's.

### Patch Changes

- Updated dependencies [cc1bbcd]
- Updated dependencies [9fcfebc]
- Updated dependencies [59121f6]
  - @substrat-run/model-providers@0.4.0
  - @substrat-run/contracts@0.97.0
  - @substrat-run/kernel@0.97.0

## 0.96.0

### Minor Changes

- 218d39a: `mountPublicSurface` — a surface anybody's browser may call, from a page the vertical never
  served. It mounts a route group that runs as one service principal the vertical names, with
  no authenticated caller anywhere in the path, and answers CORS in middleware from an async
  resolver read per request — including the preflight, which is the first place a live
  embedding allowlist has to be true. An unlisted origin is refused before the handler, so
  withholding `access-control-allow-origin` is not the only thing standing between a leaked
  session token and a write.

### Patch Changes

- d0cde56: `/internal/reconcile` now runs the vertical's own `onProvision` hook after the kernel half, so a repair repairs everything a provision creates. Before this it re-projected roles and re-seated the owner and stopped, which meant anything a vertical mints for itself — service principals, a site registration — could never reach a scope that predated it: `/internal/provision` is called at install and never again. Hooks are already required to be idempotent, so this asks nothing new of one.
- Updated dependencies [db5a3da]
  - @substrat-run/contracts@0.96.0
  - @substrat-run/kernel@0.96.0
  - @substrat-run/model-providers@0.3.2

## 0.95.1

### Patch Changes

- Updated dependencies [d9ab34d]
  - @substrat-run/contracts@0.95.1
  - @substrat-run/kernel@0.95.1

## 0.95.0

### Patch Changes

- Updated dependencies [f065a84]
- Updated dependencies [7bf77df]
  - @substrat-run/contracts@0.95.0
  - @substrat-run/kernel@0.95.0
  - @substrat-run/model-providers@0.3.1

## 0.94.0

### Minor Changes

- 35147a9: Hosted verticals reach Workers AI through a **binding**, not a credential (#1054). A provider row may declare `binding`, meaning it is also reachable through a runtime capability rather than over HTTP with a token; `createModelHost({ aiBinding: env.AI })` supplies it, and the control plane binds `env.AI` on every pushed script. The `cloudflare` row is then runnable with no `CLOUDFLARE_AI_*` set anywhere — nothing on the script to read, leak or rotate, and Workers AI bills the account that owns it. The HTTP transport is unchanged for hosts that have a token (the local builder studio). Also replaces the default model: `@cf/meta/llama-3.1-8b-instruct` was deprecated on 2026-05-30 and fails at runtime; the default is now `@cf/meta/llama-3.1-8b-instruct-fast`.

### Patch Changes

- 733469b: These packages' `test/` directories are now typechecked. Nothing they ship changes — the
  build tsconfig already emitted from `src` alone — but their `typecheck` script now compiles
  the tests too, which caught a `vertical-host` test fixture that had drifted from
  `VerticalScopeHost` and stayed green for months.
- 35147a9: The model runtime is bound only for a vertical that declares it (#1054). `substrat.usesModels` in package.json travels with the version, like `outbound` and `sendsEmail`, and the control plane binds `env.AI` only when the platform allows it AND the version asked — so the capability appears in a manifest diff a human reads at admit, rather than being granted to every pushed script. `ModelHost.status()` now applies exactly `createModel()`'s rule: only a row declaring a binding transport is credential-free, so a direct row's factory no longer reports a keyless provider as configured.
- Updated dependencies [692cb92]
- Updated dependencies [c9f3bac]
- Updated dependencies [e6dbb7b]
- Updated dependencies [568ba88]
- Updated dependencies [1fc01d3]
- Updated dependencies [35147a9]
- Updated dependencies [35147a9]
  - @substrat-run/contracts@0.94.0
  - @substrat-run/kernel@0.94.0
  - @substrat-run/model-providers@0.3.0

## 0.93.0

### Minor Changes

- 722c2cc: The platform's model host (#1054, step 2). `@substrat-run/vertical-host/model` exports `createModelHost({ env, factories, guard, record })`: resolve a `provider:model` against platform-held credentials, consult the host's policy before the bytes go out, run the call, and produce one `ModelUsageLine` — token counts as the provider reported them (`reported: false` when it reported none, never an estimate), list price from the rate card on our side, attributed with the five fixed keys — handed to the host's ledger. Provider-neutral by construction; it lives around operations, never inside a scope's transaction. Contracts gains `modelAttribution` and `modelUsageLine`, the shared vocabulary the control plane will parse at the drain.

### Patch Changes

- 4bbcf6b: Cloudflare's AI Gateway extras as properties of its row (#1054, step 5). `requestHeadersFor(provider, { attribution, env })` returns the per-request headers a row's endpoint wants: for `cloudflare`, the five attribution keys as `cf-aig-metadata`, `cf-aig-collect-log-payload: false` so the gateway never retains a prompt or an answer, and `cf-aig-gateway-id` when `CLOUDFLARE_AI_GATEWAY_ID` names one; for every other row, nothing. The model host attaches them to each call without knowing which case it is in. A sixth metadata key is refused rather than silently dropped.
- 9606869: ticket0 answers through the platform's model host (#1054, step 4). The per-install `CF_ACCOUNT_ID` / `CF_AI_TOKEN` settings are gone; a desk's setting is only `TICKET0_MODEL`, a `provider:model` from the platform catalog (default `cloudflare:@cf/meta/llama-3.1-8b-instruct`), run on the platform's credential. `record-answer` takes the host's usage line beside the token counts and raises it to the platform ledger as a `model-usage` intent in the same transaction as the meter entries. Settings → Assistant shows where inference runs (vendor, location, what is sent) and, when the platform cannot run the chosen model, exactly which credential it is missing. `ModelHost.status` now carries that hosting disclosure.
- Updated dependencies [4bbcf6b]
- Updated dependencies [722c2cc]
- Updated dependencies [f93cab4]
- Updated dependencies [df4ffd1]
- Updated dependencies [0a536b7]
  - @substrat-run/model-providers@0.2.0
  - @substrat-run/contracts@0.93.0
  - @substrat-run/kernel@0.93.0

## 0.92.1

### Patch Changes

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

### Minor Changes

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

### Patch Changes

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

### Patch Changes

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

- Updated dependencies [83b0ca3]
  - @substrat-run/contracts@0.80.0
  - @substrat-run/kernel@0.80.0

## 0.79.0

### Minor Changes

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

### Patch Changes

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

### Minor Changes

- e3c3e2b: `mountOperations` answers a refused permission with 403, and hands the vertical
  the seam it was missing.

  Every failure the derived mount could produce came back as `500 Internal Server
Error`. A permission denial — the most common non-success outcome in a
  permissioned system, and one the kernel raises as a typed `PermissionDenied` —
  was indistinguishable from a crash, and so was an input that failed to parse
  (#791). Only the success case was right.

  The failure is worse than a wrong number: a client that reads `ok` off every
  reply cannot find it on a raw result at 200 either, so it falls back to
  `res.ok` — true — and renders empty screens successfully, on every endpoint, with
  no error anywhere.

  **The kernel's own vocabulary is now mapped, and nothing else is.** A refused
  permission is 403, a `ZodError` is 400, a body that is not JSON is 400, an
  `HTTPException` keeps the status it already chose (so `resolveStub` refusing an
  anonymous call is still 401), and a Durable Object / runtime fault is 502 (#559).
  Anything else is **re-thrown untouched**, so a vertical's own `app.onError` still
  receives its own domain errors exactly as before and keeps mapping them.

  What is mapped is re-thrown as an `HTTPException`, not answered directly: this
  decides the _status_, and an app that owns an error envelope goes on owning the
  _body_. `mountPlatformSurface`'s handler already reads the status and wraps the
  message, so a worker mounting both surfaces gets one envelope at the right code.

  **Two new options for a vertical that wants the shape too.** `respond(c, result,
operation)` decides the success response — the mount had already decided that
  much while leaving failures to the vertical, so an adopting vertical's envelope
  ended up defined in two places in two vocabularies. It is also the honest home
  for per-request work between the invoke and the response (stripping a field the
  caller may not see, relaying a credential, sending mail); the alternative
  verticals were reaching for is a `resolveStub` whose `invoke` returns an envelope
  instead of the operation's result, which makes `ScopeStub` a lie. `onError(c,
error, operation)` decides the failure response, and may return `undefined` to
  fall through to the mapping above.

  Both are optional and both default to today's behaviour, so the only change to an
  existing mount is that statuses stopped lying.

  The classification itself moved into one module shared with
  `mountPlatformSurface`, which has answered the same question since #510 — two
  surfaces on the same worker disagreeing about the same kernel errors was one
  vocabulary too many. It is exported as `classifyError` for a vertical that wants
  to reuse it in a handler of its own.

### Patch Changes

- @substrat-run/contracts@0.76.0
- @substrat-run/kernel@0.76.0

## 0.75.0

### Minor Changes

- 20818ce: `mountOperations` types the values a URL carries, and refuses a route that can
  never be reached.

  Two things a hand-written route table did for free, found by a vertical with 195
  declared routes that could not switch to the derived mount without them (#785).

  **A query string carries no types.** `?limit=100` arrived as the string `'100'`,
  so an operation declaring `limit: z.number().int().optional()` rejected its own
  endpoint with "expected number, received string". That is the most common read
  shape there is — 29 of that vertical's 81 reads carry a paging `limit` — and the
  mount, not the model, is where the fix belongs. Declaring `z.coerce.number()`
  instead would make the transport's problem true everywhere else too: for the
  JSON body, for a direct `stub.invoke`, and for every test. `input` is the same
  Zod object the handler parses, and it has to stay transport-agnostic to be worth
  anything.

  So the mount reads the declared shape and coerces the fields whose declared type
  cannot be a string — `number`, `boolean`, `bigint`, looked through `optional`,
  `nullable`, `default`, `catch` and a pipe's input side. Path parameters get the
  same treatment, since `/pages/{page}` had the identical problem. Chosen over
  coercing by JSON grammar, which cannot tell `?q=123` the search term from
  `?q=123` the number without an encoding convention every caller has to honour.
  A value the declared type cannot accept passes through unchanged, so the error
  still names what the caller actually sent rather than "received nan".

  **Registration order decided routing by operation name.** Hono dispatches in
  registration order, and this registered in alphabetical order of the operation
  name — a name with no relationship to routing precedence. `support/get` sorts
  before `support/list-mine`, so a live `GET /support/issues/mine` disappeared
  behind `GET /support/issues/{id}`: no error, no warning, just an endpoint that
  silently belonged to its neighbour.

  Routes are now ordered by path specificity, segment by segment, static before
  parameter. That is not a house rule — it is the precedence OpenAPI already
  writes down for exactly this case, and it keeps a reserved word in an id slot
  working without renaming a live URL.

  What ordering cannot resolve now fails loudly: two operations that dispatch
  identically (same method, same path shape, different parameter names) throw at
  mount naming both, because there is no reading under which both are live.

### Patch Changes

- Updated dependencies [89c2113]
  - @substrat-run/kernel@0.75.0
  - @substrat-run/contracts@0.75.0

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
  - @substrat-run/contracts@0.64.0
  - @substrat-run/kernel@0.64.0

## 0.63.0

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

### Patch Changes

- a16a3d4: fix(vertical-host,control-plane): a platform fault answers 502, and the control plane keeps its own logs (#559)

  The `/internal/*` error envelope defaulted every unrecognized throw to 400 — so a
  Cloudflare DO SQLite storage fault (`internal error; reference = <id>`) crossed the
  control plane's verbatim passthrough and reached CI dressed as "you sent a bad
  request", unresolvable by anyone but Cloudflare support and invisible to every
  retry convention that (correctly) refuses to retry a 4xx. The envelope now
  recognizes infrastructure-fault shapes — workerd's `retryable`/`overloaded` flags,
  the redacted DO SQLite message, DO resets — answers 502 with the message intact,
  and logs `vertical-host.platform-fault` structured so the vertical's observability
  keeps stage + reference queryable. App errors that merely mention "internal error"
  mid-sentence stay 400; explicit HTTPException statuses stay authoritative.

  The control-plane worker also gains `observability: enabled` (prod and env.test):
  its own `deploy.upload.failed` / `control-plane.unhandled` diagnostics previously
  existed only in a live `wrangler tail`.

- Updated dependencies [b387919]
- Updated dependencies [fa81319]
  - @substrat-run/contracts@0.54.0
  - @substrat-run/kernel@0.54.0

## 0.53.0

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

- @substrat-run/contracts@0.48.1
- @substrat-run/kernel@0.48.1

## 0.48.0

### Patch Changes

- Updated dependencies [791e4fd]
  - @substrat-run/contracts@0.48.0
  - @substrat-run/kernel@0.48.0

## 0.47.0

### Patch Changes

- Updated dependencies [6a7b4a8]
- Updated dependencies [a90dec0]
- Updated dependencies [3fcf34b]
  - @substrat-run/kernel@0.47.0
  - @substrat-run/contracts@0.47.0

## 0.46.0

### Minor Changes

- 54d3d0e: Add `@substrat-run/vertical-host` — the platform's `/internal/*` management contract
  (provision, reconcile, introspection, the read-only SQL console, platform-request drain,
  snapshot/delete/export/restore, bookmarks/rewind, configure) plus the guaranteed `{ error }`
  response envelope, authored once and mounted with `mountPlatformSurface(app, deps)`.

  Verticals no longer hand-copy these routes and a Hono `onError` into their own `worker.ts` —
  copies that had already drifted (route sets disagreed; some workers shipped without the error
  handler, so a failing `/internal/restore` reached the control plane as the runtime's bare
  `Internal Server Error` with no diagnosis, issue #510). Meridian, Manyfold and the
  `create-substrat` template now mount the shared surface; a repo-wide `hono` override pins a
  single version so the mounted `Hono` app type matches its consumers.

### Patch Changes

- @substrat-run/contracts@0.46.0
- @substrat-run/kernel@0.46.0
