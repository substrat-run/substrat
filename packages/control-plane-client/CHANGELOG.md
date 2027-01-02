# @substrat-run/control-plane-client

## 0.34.2

### Patch Changes

- Updated dependencies [4c84389]
- Updated dependencies [4c84389]
- Updated dependencies [4c84389]
- Updated dependencies [c92e349]
- Updated dependencies [c92e349]
- Updated dependencies [483fbdd]
- Updated dependencies [c92e349]
- Updated dependencies [cdc0570]
- Updated dependencies [c92e349]
- Updated dependencies [4b125f4]
  - @substrat-run/contracts@0.301.0

## 0.34.1

### Patch Changes

- Updated dependencies [ac93a15]
- Updated dependencies [181b19d]
- Updated dependencies [61000f8]
- Updated dependencies [340787a]
- Updated dependencies [6c4c9eb]
- Updated dependencies [e775f4e]
- Updated dependencies [c7faa4d]
- Updated dependencies [e8c3de6]
- Updated dependencies [88ac57c]
  - @substrat-run/contracts@0.300.0

## 0.34.0

### Minor Changes

- 3913966: A scope's move names the Durable Object classes that stay on the script it leaves, a push onto an existing preview names what its copy did not take, and a rebind of a scope with its data onto another app is refused while it would leave a class its request does not name (`leaveClasses`) or a database the app binds by id and the other app does not.
- 0e8cacf: A promote's review and its answer (`warnings`) say when only one of the served and the incoming version keeps sign-in in `IdentityDO`, and what that means for the installs already there. It is a warning, and the promote goes on.

### Patch Changes

- Updated dependencies [4355319]
- Updated dependencies [0e8cacf]
- Updated dependencies [768d4c5]
- Updated dependencies [d4ebb3a]
  - @substrat-run/contracts@0.299.0

## 0.33.0

### Minor Changes

- 1bfa562: A moved scope is served only from the move's own copy, and only where that holds what the source confirmed: writes are refused while the route changes (503, `scope_moving`, send again), and the old copy takes none after it. The answer and the admin log name an end that could not be held (`sourceNotSealed`, `targetNotHeld`).
- c4e0120: A move to another script takes the scope's rows in the app's `IdentityDO` along: who signs in, open invites, the owner's seat and its settings. Such an app is no longer refused for keeping them. A rebind onto another app takes the sign-in setting and names the others in `settingsLeftOut`.
- 1bfa562: A rebind onto another app is refused before anything is copied where the install keeps files or a tenant database, and the review names them (`storesNotMoved`).

### Patch Changes

- Updated dependencies [84a5792]
- Updated dependencies [1bfa562]
- Updated dependencies [43f73e0]
- Updated dependencies [0387215]
- Updated dependencies [b7b090e]
- Updated dependencies [ba25109]
- Updated dependencies [bb6d267]
- Updated dependencies [029464d]
  - @substrat-run/contracts@0.298.0

## 0.32.1

### Patch Changes

- d636999: A move to another script is refused, before anything is uploaded or copied, when the version a scope runs holds state the platform cannot move, or when that cannot be read. `adopt-serving` and `rebind-vertical` also refuse a scope whose parent or child scopes would stay behind. A promote goes through and names the installs it left in `installsNotMoved`, as adopting every install of an app now does. A preview's version bind still goes on, and its answer says in `leftBehind` what stayed.
- d636999: A promote that cannot move one install, because the app at one end was built before a copy could carry a value the install holds, names it in `installsNotMoved` with the reason and moves the rest.
- d636999: A masked export keeps ids as they are, the ids inside references included (an app that uses an address as an id shows it in a masked file), says that it is masked, and is refused when restored over a live app; a backup taken of a copy loaded from such a file is refused there too; the restore's admin row says what was loaded and whether it was masked. An install in another deployment of the platform is a live app: a masked file goes into a preview of it.
- 1585e10: A move onto a serving script copies again when the scope was written to while it was being moved, at most three times with a short wait before each, and is then refused with the scope served as it was. Every copy is a move of its own, with its own lease. A promote names each install it left, also one whose copy was written to before it was served or whose move took longer than a move may, and goes on; `intact` marks one that is served as it was. A move whose bind landed and whose answer was lost is answered as made. `settleScopeScriptCopy` takes `ifPending`.
- 9a32908: A promote overtaken by a later one no longer answers that it should be promoted again, which would have taken the app back. It names the installs it left to the later promote.
- d636999: A restore of a backup with cells that hold no value names each table and column. Platform staff can load it with `substrat scope restore --accept-empty-cells <reason>` (`acceptEmptyCells` in `RestoreBody`): those cells become `NULL`, and the admin log records the reason and the columns. A column that must hold a value refuses the backup. In a scope store such a cell always refuses the backup.
- d636999: `substrat promote --review-only` names the scopes that refuse the version's roles, with the refusal, before a promote is tried. The promote-impact read answers it only when asked (`?roles=1`).
- Updated dependencies [840f478]
- Updated dependencies [93ba9b1]
- Updated dependencies [7499e3b]
- Updated dependencies [b1c6735]
- Updated dependencies [8346f3e]
- Updated dependencies [76e9c05]
- Updated dependencies [812b9cc]
- Updated dependencies [d636999]
- Updated dependencies [66a4ba3]
- Updated dependencies [509b768]
- Updated dependencies [ad31b8b]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [e8185ac]
- Updated dependencies [753904b]
- Updated dependencies [d636999]
- Updated dependencies [6eb27f5]
- Updated dependencies [f019d66]
- Updated dependencies [d636999]
- Updated dependencies [4061bd6]
- Updated dependencies [96f0143]
- Updated dependencies [330e1b2]
- Updated dependencies [d636999]
- Updated dependencies [f4dc41d]
- Updated dependencies [8bd0a23]
  - @substrat-run/contracts@0.297.0

## 0.32.0

### Minor Changes

- 0a1a47f: A dump carries the scope's views, filed under the first module table it carries, and says which kinds of object it looked for (`objectKinds`). A load drops every view before the tables and makes the dump's views again after everything else, refusing one that does not read; with `acceptSchemaLoss` it leaves such a view out and its admin row names it. A dump in which any module table does not say it looked for views is refused when the app's migrations its journal names make a view, unless a person passes `acceptSchemaLoss`. A move into a facet carries views, and refuses a view that does not read before it copies. A captured copy refuses a view made or dropped while it reads. The signed door holds a restore's `acceptSchemaLoss` to the signed body. `substrat scope restore` from a `.sqlite` says it looked for views only when the file holds one.
- 0a1a47f: `substrat scope restore --accept-schema-loss <reason>` loads a backup the platform refuses for its indexes, triggers or views, and the admin log records the reason. `RestoreBody` takes `acceptSchemaLoss`.

### Patch Changes

- 0a1a47f: A copy of a scope carries bytes, infinite numbers and integers past 2^53: exports, backups, forks, moves and pulled files write them tagged, and a restore reads them back. An app built with an older kernel refuses such a copy and is named as the reason: push it again. A small integer in a column with no type may come back as a real, as before. A table whose INTEGER PRIMARY KEY is past 2^53 is refused by name. A masked export hands no bytes over. A restore refuses a file holding a value no column can hold, and changes nothing.
- 0a1a47f: A promote's audit row names the safety copies it took, and its answer and `substrat promote` name the indexes and triggers a restore of a backup does not put back. A backup a restore would refuse does not count as a safety copy, and is not kept.
- b3ce7d0: A push token can no longer release a private app without the copies of other teams' installs: only a signed-in person acknowledges those (`--no-copy`). A release that changes the database says how many suspended and archived installs it did not copy. Other teams' active installs of a private app are copied before it too, are named in numbers only, and go without a copy only when acknowledged in those counts.
- Updated dependencies [0a1a47f]
- Updated dependencies [b3ce7d0]
- Updated dependencies [0a1a47f]
- Updated dependencies [0a1a47f]
- Updated dependencies [a0ed486]
- Updated dependencies [8be06d9]
  - @substrat-run/contracts@0.296.0

## 0.31.2

### Patch Changes

- Updated dependencies [d54fb0e]
- Updated dependencies [adc5505]
- Updated dependencies [25602b3]
- Updated dependencies [7d695f3]
- Updated dependencies [8393ef7]
- Updated dependencies [686437a]
- Updated dependencies [0e6addb]
- Updated dependencies [686437a]
- Updated dependencies [7b36667]
- Updated dependencies [d57ed61]
  - @substrat-run/contracts@0.295.0

## 0.31.1

### Patch Changes

- Updated dependencies [8402f91]
- Updated dependencies [255c2cf]
- Updated dependencies [a28b7fd]
- Updated dependencies [b1501d1]
- Updated dependencies [b215de7]
- Updated dependencies [c7bcf32]
- Updated dependencies [29dd4a2]
- Updated dependencies [33199d9]
- Updated dependencies [60eaa24]
  - @substrat-run/contracts@0.294.0

## 0.31.0

### Minor Changes

- bed6fcd: A connection whose provider holds no scope bindings (mail, e-signing) reads its bindings as an empty list instead of a 501, and a binding write to one is refused as a `conflict` with reason `no_scope_bindings` (`NO_SCOPE_BINDINGS_REASON`). `substrat connection bind` and `bindings` say so in words.

### Patch Changes

- Updated dependencies [2840c18]
- Updated dependencies [fa0059f]
- Updated dependencies [0f4d7e0]
- Updated dependencies [76b91ff]
- Updated dependencies [aa84aa8]
- Updated dependencies [0f4d7e0]
- Updated dependencies [64771e3]
- Updated dependencies [0be1dcd]
- Updated dependencies [98d7898]
- Updated dependencies [abd45a0]
- Updated dependencies [0f4d7e0]
- Updated dependencies [ac1843a]
- Updated dependencies [a2fd25f]
- Updated dependencies [c241505]
- Updated dependencies [76b91ff]
- Updated dependencies [76b91ff]
- Updated dependencies [be108bd]
- Updated dependencies [a117541]
  - @substrat-run/contracts@0.293.0

## 0.30.2

### Patch Changes

- Updated dependencies [761b652]
- Updated dependencies [97be55e]
- Updated dependencies [3c69403]
- Updated dependencies [a3cf95f]
- Updated dependencies [e7fb2d3]
- Updated dependencies [e0e7f2a]
  - @substrat-run/contracts@0.292.0

## 0.30.1

### Patch Changes

- Updated dependencies [da86dc0]
  - @substrat-run/contracts@0.291.0

## 0.30.0

### Minor Changes

- 534597b: A platform-owned app's installs are copied before a release that changes their database, in every team, up to 20 a promote and inside one request's budget of time and pages (K-79, amended). Copies that run out of it part way are counted with the installs that get none. Past that, and for a listed app's installs or an earlier major's, which get no copy, such a release is refused (`pre_promote_no_copy`, counts only) until a person acknowledges how many installs in how many teams go without one: `acknowledge.noCopy`, `substrat promote --no-copy <installs>:<teams>`. It needs a current review, is taken only from a person's sign-in, asks again when a count grows, and the answer (`noCopyTaken`) and the audit row record it.

### Patch Changes

- Updated dependencies [2d63b53]
- Updated dependencies [534597b]
- Updated dependencies [22e6418]
- Updated dependencies [947427e]
- Updated dependencies [22eb489]
  - @substrat-run/contracts@0.290.0

## 0.29.0

### Minor Changes

- c520326: A promote that would take no safety copy of an install, because the install's script serves a copy carried away, is refused with nothing changed until a person names those installs (K-79, amended). The refusal (`pre_promote_copy_skipped`) lists every such install and why; `acknowledge.copySkipped` (`substrat promote --copy-skipped <id,…>`) names them, needs a current review, is taken only from a person's sign-in, and is recorded with the promote's acknowledgements. An install it does not name refuses again, and `withoutCopy` does not stand in for it.

### Patch Changes

- Updated dependencies [c8e76dd]
- Updated dependencies [f10ebe8]
- Updated dependencies [6fe27cc]
- Updated dependencies [efec327]
- Updated dependencies [c520326]
  - @substrat-run/contracts@0.289.0

## 0.28.5

### Patch Changes

- 7f3eedc: A promote that did not move an install onto the new version, because the install's script serves a copy marked as carried away, now finishes and says so: `PromoteResult` carries `installsNotMoved`, and `substrat promote` prints one line per such install. The version is live and the other installs moved.
- Updated dependencies [4cc6657]
- Updated dependencies [9b3aad2]
- Updated dependencies [2d0d332]
  - @substrat-run/contracts@0.288.0

## 0.28.4

### Patch Changes

- b2e82a1: A promote that took no safety copy of an install, because the install's script serves a copy marked as carried away, now says so: `PromoteResult` carries `safetyCopiesSkipped`, and `substrat promote` prints one line per such install, saying it was not copied, why, and that the migration runs on it without a copy.
- Updated dependencies [0d97032]
  - @substrat-run/contracts@0.287.0

## 0.28.3

### Patch Changes

- Updated dependencies [2bf8145]
  - @substrat-run/contracts@0.286.0

## 0.28.2

### Patch Changes

- Updated dependencies [127da4e]
  - @substrat-run/contracts@0.285.0

## 0.28.1

### Patch Changes

- Updated dependencies [79a0e80]
- Updated dependencies [24578bc]
- Updated dependencies [666646d]
- Updated dependencies [3ecd905]
- Updated dependencies [b3bb51f]
  - @substrat-run/contracts@0.284.0

## 0.28.0

### Minor Changes

- 97e5d08: #4379: once a tenant is reaped, its own studio workspace is deleted too: every project's hosted repositories, sandboxes, chats and build records, with each project's conversation record deleted 30 days later. Never while the tenant is still deleting and can be restored. The builder checks with the control plane that the tenant is reaped and refuses anything else, refuses while a turn or a build runs, and the control plane retries until it is done; a team's own GitHub repository is never deleted. Staff can list what would go first with `GET /tenants/:tenantId/studio-workspace`.

### Patch Changes

- Updated dependencies [b50cd80]
- Updated dependencies [ce347d4]
- Updated dependencies [1d32913]
- Updated dependencies [2e9f3c8]
- Updated dependencies [86114f7]
- Updated dependencies [79daa62]
- Updated dependencies [8d3530d]
- Updated dependencies [97e5d08]
  - @substrat-run/contracts@0.283.0

## 0.27.0

### Minor Changes

- 4523e1f: A tenant's connection can be shared with named scopes of its app (#4823, D-99): `PUT /tenants/:tenantId/connections/:id/shares/:scopeId` (only by the person who connected it), `DELETE` to take a scope off, `GET …/shares` to read the list, and `shareConnectionScope`, `unshareConnectionScope` and `listConnectionShares` on the client. A scope on the list binds the connection through its own on-request landing with its own options, as it binds a connection of its own, and the bindings read with `connections: true` answers it under `shared`, label and status only. A scope off the list is answered as if the connection did not exist. Taking a scope off ends its use at once: its landing key and binding are taken back there, and what it landed stays. Each change is a `shareConnectionScope` audit row (`HostAdmin.recordConnectionShareChange`). Nothing is shared by default, and an every-install landing is unchanged.

### Patch Changes

- a5ad15a: K-63: a call to an app's people master reaches only the install the tenant bound as its master. The `PEOPLE_MASTER_BINDING` switch and the answer by name it fell back to are removed: the directory, the routing read model and the drain refuse an unbound master (`master-unbound`) on every host, and a directory's peer answers published before this are computed again once. A promote now binds the people master as the install step does, whatever `PEOPLE_BINDING_BACKFILL` says; that switch gates only the staff backfill's writes.
- Updated dependencies [ed1a82f]
- Updated dependencies [4523e1f]
- Updated dependencies [e8a1f15]
- Updated dependencies [a5ad15a]
- Updated dependencies [035cd88]
- Updated dependencies [4454e00]
- Updated dependencies [ac5928e]
- Updated dependencies [01e4e7e]
  - @substrat-run/contracts@0.282.0

## 0.26.1

### Patch Changes

- Updated dependencies [6eb82da]
- Updated dependencies [d837ebc]
- Updated dependencies [103d2e7]
  - @substrat-run/contracts@0.281.0

## 0.26.0

### Minor Changes

- 246ded4: Staff can backfill the builder-studio projects removed before a removal marked them for deletion (`POST /builder-studio/removed-projects/backfill`): a dry run by default, a project marked only when no studio workspace of its team still lists it, its 30 days counted from the run, and each page written to the admin log (`backfillStudioRemovedProjects`). Staff drop a mark made by mistake with `POST /builder-studio/removed-projects/:projectId/keep` (`keepStudioRemovedProject` on the admin log), and the daily purge asks the team's agent and every admitted scope's again before it deletes. `HostAdmin.studioAdmittedScopes` lists a tenant's scopes with a studio admission on record, and `ControlPlaneClient.studioAdmittedScopes` reads them.

### Patch Changes

- Updated dependencies [39f9424]
- Updated dependencies [6d2532f]
- Updated dependencies [741077c]
- Updated dependencies [0a8ebea]
- Updated dependencies [af4c31f]
- Updated dependencies [ca17eeb]
- Updated dependencies [ed557c0]
- Updated dependencies [246ded4]
- Updated dependencies [1aea606]
  - @substrat-run/contracts@0.280.0

## 0.25.0

### Minor Changes

- 58ae1d0: Staff can read who holds which role in an app's scope and take back one named seat (#3721): `substrat scope seats <scopeId>` lists each seat with the holder its role records (`unrecorded` for a role stored before holders were recorded), and `substrat scope unseat <scopeId> --principal <id> --role <key>` prints the role's seats and takes back the one named, in the app's own deployment. It never takes the owner of record's seat in the owner's role, nor their last seat; a seat in a role stored `holder: 'system'` is taken only with `--system-held`; each take-back is audited as a member change (`take-back`). New staff-only routes: `GET /tenants/:tenantId/scopes/:scopeId/role-seats` and `POST …/role-seats/take-back`; on the app, `/internal/role-seats` and `/internal/role-seats/take-back` (an app pushed before them answers that it must be pushed again). The refusal of a system-held role whose seat predates recorded holders now names the two commands.

### Patch Changes

- Updated dependencies [a62439e]
- Updated dependencies [75a34a0]
- Updated dependencies [defc3e5]
- Updated dependencies [fd57ead]
- Updated dependencies [58ae1d0]
- Updated dependencies [cf532aa]
  - @substrat-run/contracts@0.279.0

## 0.24.0

### Minor Changes

- 692ecdb: Staff can mark a team not billable (D-88, amended 2026-12-24). The platform-granted `not-billable` entitlement carries no plan and an optional end; the reason is kept only on the admin-log row, through the new audit-only `note` on `grantEntitlement`, which no grant stores and `GET /admin-log` shows only to staff. Ending a mark is a row of its own, so who ended it is recorded beside who set it. The staff routes `/tenants/:tenantId/billing/not-billable` set and end it, and so does `substrat billing not-billable`. Every place that judges a payer asks `readPayerStanding`; a mark is not a card for the second-team limit. The console shows the mark on the tenant page, the tenant list and Meters, and the dashboard's Billing tab says the team is not billed. The mark counts in no licensing meter (`foldMeterReading`). A card granted or a mark set releases the hold and pause of every tenant the payer pays for, even when the payer's own row already reads clear.

### Patch Changes

- Updated dependencies [b12ef4f]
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
- Updated dependencies [1c28bc4]
- Updated dependencies [b629a68]
- Updated dependencies [692ecdb]
- Updated dependencies [8b85ddc]
- Updated dependencies [d99e9f2]
- Updated dependencies [a7ba5b2]
  - @substrat-run/contracts@0.278.0

## 0.23.0

### Minor Changes

- 91c16d6: A promote onto a release that takes its people from another app settles each install it moved as the install step would (the tenant's one live install of the master, or a held binding recorded as the master's). It writes only where `PEOPLE_BINDING_BACKFILL=on`; elsewhere it writes nothing and answers what it would bind (`peopleBindings.dryRun`, `wouldBind`). Either way the answer, printed by `substrat promote`, lists the installs whose tenant must still choose. The owner seat says when an install owes that choice (`peopleChoice`), and the dashboard's app page shows it.

### Patch Changes

- fe6bf0c: A promote's people-master step that a failure stops partway still answers the bindings it wrote before it, the install it failed on and the installs it did not try (`peopleBindings.notTried`), and `substrat promote` prints all three.
- Updated dependencies [db39f7e]
- Updated dependencies [52b7dda]
- Updated dependencies [b177de0]
- Updated dependencies [f51e41b]
- Updated dependencies [e5d8d49]
- Updated dependencies [91c16d6]
- Updated dependencies [7f75584]
- Updated dependencies [33f1325]
- Updated dependencies [860a552]
- Updated dependencies [56792c3]
- Updated dependencies [9605f74]
- Updated dependencies [4115155]
  - @substrat-run/contracts@0.277.0

## 0.22.2

### Patch Changes

- Updated dependencies [a67af49]
- Updated dependencies [27e0ee9]
  - @substrat-run/contracts@0.276.0

## 0.22.1

### Patch Changes

- Updated dependencies [6d3c8bb]
- Updated dependencies [3e1fdd1]
- Updated dependencies [c8375c3]
- Updated dependencies [f20b754]
- Updated dependencies [bc1c317]
  - @substrat-run/contracts@0.275.0

## 0.22.0

### Minor Changes

- 9c5d997: A promote review asks for exactly what the promote refuses, and names each Durable Object class added or removed.

### Patch Changes

- Updated dependencies [9c5d997]
  - @substrat-run/contracts@0.274.0

## 0.21.6

### Patch Changes

- Updated dependencies [c6125f0]
  - @substrat-run/contracts@0.273.0

## 0.21.5

### Patch Changes

- Updated dependencies [c580b71]
  - @substrat-run/contracts@0.272.0

## 0.21.4

### Patch Changes

- Updated dependencies [ca03b79]
  - @substrat-run/contracts@0.271.0

## 0.21.3

### Patch Changes

- Updated dependencies [63567b2]
- Updated dependencies [1c1f8b2]
  - @substrat-run/contracts@0.270.0

## 0.21.2

### Patch Changes

- Updated dependencies [4e16fa6]
- Updated dependencies [98bd6ec]
- Updated dependencies [3000ec6]
  - @substrat-run/contracts@0.269.0

## 0.21.1

### Patch Changes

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
- Updated dependencies [36b724a]
- Updated dependencies [10a7313]
- Updated dependencies [14fcab4]
- Updated dependencies [55f7ff5]
- Updated dependencies [3a5d040]
- Updated dependencies [62b9d50]
- Updated dependencies [8cac15a]
  - @substrat-run/contracts@0.268.0

## 0.21.0

### Minor Changes

- 3426f20: `substrat scope status` and the console's scope page say how many of the running version's migrations a scope has recorded, and which are missing, or why that is unknown. The platform sweep no longer reports migration figures from a control plane that runs no modules, where every scope read as migrated.

### Patch Changes

- Updated dependencies [fd2bd5f]
- Updated dependencies [35ec5b7]
- Updated dependencies [0f90784]
- Updated dependencies [51beb9f]
- Updated dependencies [d2f45f6]
- Updated dependencies [5234ee7]
- Updated dependencies [1cd2aa7]
- Updated dependencies [2b77211]
- Updated dependencies [d00921f]
- Updated dependencies [543d2f2]
  - @substrat-run/contracts@0.267.0

## 0.20.3

### Patch Changes

- Updated dependencies [9d2744b]
- Updated dependencies [30a9eb0]
  - @substrat-run/contracts@0.266.0

## 0.20.2

### Patch Changes

- Updated dependencies [ab1d8f4]
- Updated dependencies [8ff7946]
- Updated dependencies [8a22d8a]
- Updated dependencies [d5b3442]
- Updated dependencies [2d1e228]
- Updated dependencies [3792ee8]
- Updated dependencies [d5d73ac]
- Updated dependencies [fc97662]
- Updated dependencies [d26478d]
- Updated dependencies [f57eef5]
- Updated dependencies [40b9512]
- Updated dependencies [56ed8fe]
- Updated dependencies [98c6d9f]
- Updated dependencies [9dd7fe1]
- Updated dependencies [1c80600]
- Updated dependencies [edca19a]
- Updated dependencies [02a5771]
- Updated dependencies [126ac06]
- Updated dependencies [4f2c4fe]
- Updated dependencies [5d4144b]
- Updated dependencies [c00fc0c]
- Updated dependencies [69cc2ac]
- Updated dependencies [6b3df3e]
- Updated dependencies [aae44b9]
  - @substrat-run/contracts@0.265.0

## 0.20.1

### Patch Changes

- Updated dependencies [fd59c8d]
- Updated dependencies [c29549e]
- Updated dependencies [7250c66]
- Updated dependencies [c0e7cef]
- Updated dependencies [5603d00]
- Updated dependencies [fc055b6]
- Updated dependencies [ae542e2]
- Updated dependencies [72945ae]
- Updated dependencies [c72ebd3]
- Updated dependencies [d561e17]
- Updated dependencies [5b6b6a7]
- Updated dependencies [15c8e10]
- Updated dependencies [186bf65]
  - @substrat-run/contracts@0.264.0

## 0.20.0

### Minor Changes

- 39fbd5d: `substrat install <slug>` installs an app the workspace owns at its prod version, and `substrat update <slug|scopeId>` moves an install to the current prod version, with no visit to the dashboard. Both require the signed-in person to have permission to manage apps in the selected workspace. A resumed binding reports an unknown owner-seat reservation. An install that needs a choice the workspace leaves open is refused, naming the flag that makes it; an update that would break another install's imports is refused with the listing, unless `--ack-export-break`. Running `substrat install` again finishes an install an earlier attempt left part way. Installs made this way appear in the dashboard's Apps list once they finish. The kernel exports the home-scope rule over scope rows already read (`homeScopeAmong`, `isHomeScopeCandidate`).

### Patch Changes

- 99d1d55: A promote refused because its safety copy failed asks, in the promote dialog, whether to release it without a copy (K-79).
- c978bdd: A promote whose answer is lost reports the current channel and any different serving version while leaving the request outcome unknown, and a promote may use more CPU time to copy a large app.
- Updated dependencies [39fbd5d]
- Updated dependencies [06c68d8]
- Updated dependencies [175d316]
- Updated dependencies [9cff2d3]
- Updated dependencies [e36b63b]
- Updated dependencies [477bc89]
  - @substrat-run/contracts@0.263.0

## 0.19.6

### Patch Changes

- Updated dependencies [982b7b0]
- Updated dependencies [59d7da9]
- Updated dependencies [e093f4c]
  - @substrat-run/contracts@0.262.0

## 0.19.5

### Patch Changes

- Updated dependencies [fca8335]
  - @substrat-run/contracts@0.261.0

## 0.19.4

### Patch Changes

- Updated dependencies [edaa457]
- Updated dependencies [864118e]
- Updated dependencies [8597299]
- Updated dependencies [ba7cf2d]
  - @substrat-run/contracts@0.260.0

## 0.19.3

### Patch Changes

- Updated dependencies [a60d8bf]
- Updated dependencies [6ef7c6c]
- Updated dependencies [2969d4f]
- Updated dependencies [e43f657]
  - @substrat-run/contracts@0.259.0

## 0.19.2

### Patch Changes

- Updated dependencies [1d8617a]
  - @substrat-run/contracts@0.258.0

## 0.19.1

### Patch Changes

- Updated dependencies [6589d68]
- Updated dependencies [29a41f3]
- Updated dependencies [60d1432]
- Updated dependencies [68e95a6]
- Updated dependencies [31df219]
- Updated dependencies [49ab03a]
  - @substrat-run/contracts@0.257.0

## 0.19.0

### Minor Changes

- 244f40a: D-94: a person an app lets build for a scope confirms the install of a plugin built for it (`studioInstallFor`, `ControlPlaneClient.studioInstall`). The app is asked again on every call. The confirmation names the digests of the version's install review and of the promote review over the version it replaces, and the entitlement keys the plugin needs that the tenant does not hold, and anything else answers the review again. It adds the plugin's own name and none of those: an install that needs one the tenant lacks is refused until the workspace's owner adds it. The own name counts as one of them when an engine, or another app the tenant can install or runs, goes by it (`ownNameEntitlement`). A plugin the tenant suspended or archived is refused until the tenant turns it on or installs it again. Each step is a request to the control plane's own route as the tenant holding the scope, and each install is written to that tenant's admin log first (`confirmStudioInstall`).
- 244f40a: D-94: a plugin a store owner installs from the studio gets a default hostname and a sign-in at the auth-server its store signs in at. `POST /internal/managed-client` takes an optional `place`, which lists the app beside its tenant's other places in the same transaction as its client, and a later delivery of the tenant's set leaves it listed. `studioInstall` answers `hostname` and `signsIn`. The reap of a plugin built for a scope removes its client and place at the tenant's own auth-servers too.
- 028d439: D-94: a person an app lets build for one scope gets a studio workspace of that scope's own. An allowed answer to `studioBuilder` carries `place`: the tenant holding the scope, the app serving it, and the contracts it offers, which are all a plugin built there may use.

### Patch Changes

- Updated dependencies [dc3b321]
- Updated dependencies [8be7d9e]
- Updated dependencies [244f40a]
- Updated dependencies [244f40a]
  - @substrat-run/contracts@0.256.0

## 0.18.0

### Minor Changes

- 38662bd: A promote that changes the database of a private app copies every install before the new code is served, and is refused with nothing changed when a copy fails. `substrat promote … --without-copy` (`acknowledge.withoutCopy`) releases it without one, and is recorded. The copy is a backup the platform deletes after 30 days; `promoteVersion` takes `judgeOnly` (K-79).

### Patch Changes

- Updated dependencies [38662bd]
- Updated dependencies [22a9c68]
- Updated dependencies [7e21262]
- Updated dependencies [b2e6275]
- Updated dependencies [b2e6275]
- Updated dependencies [3b74595]
- Updated dependencies [2224604]
- Updated dependencies [91068a5]
- Updated dependencies [b18c31a]
- Updated dependencies [47e9645]
- Updated dependencies [c383787]
- Updated dependencies [2eedf53]
  - @substrat-run/contracts@0.255.0

## 0.17.0

### Minor Changes

- 7aad3ed: `DELETE /tenants/:t/connections/:id/bindings/:scope` and `substrat connection unbind` take one app off a shared connection, leaving the connection and its other apps.
- 00060eb: D-94: a person an app lets build in a scope pushes with a scope-builder credential (`mintScopeBuilderToken`, `scopeBuilderTokenAuth`), handed to the studio with the app's `allowed` answer. It reaches only the deploy routes, and a push is refused before anything is published unless it is a plugin whose every use the app serving the scope offers, it names no other app (`calls`, `people`) and imports no events by name, and an app already registered was recorded as built for that scope (`scopeBuildRefusal`). The directory records that scope on the app (`builtForScope`). Which app it may push, and that the scope is an active one, is judged before the build starts too (`scopePushTarget`), the directory refuses a registration for one scope on an app not recorded as built for it, and the build's source is kept in the scope's own studio workspace (`BUILT_FOR_SCOPE_HEADER`, the optional `builtForScope` of `SourceBuildService`), so a refused push changes no source of the tenant's.

### Patch Changes

- Updated dependencies [cd15762]
- Updated dependencies [1240470]
- Updated dependencies [a325431]
- Updated dependencies [80065ec]
- Updated dependencies [b5437b5]
- Updated dependencies [8c78b04]
- Updated dependencies [99644ce]
- Updated dependencies [38d1f87]
- Updated dependencies [79ac887]
- Updated dependencies [ce2b854]
- Updated dependencies [c334e0d]
- Updated dependencies [7aad3ed]
- Updated dependencies [00060eb]
- Updated dependencies [dbc41d1]
- Updated dependencies [e793a5b]
- Updated dependencies [54e7cb4]
- Updated dependencies [ee65aed]
- Updated dependencies [2d3255b]
- Updated dependencies [a0a232a]
  - @substrat-run/contracts@0.254.0

## 0.16.0

### Minor Changes

- e326f84: `@substrat/studio.builder@1` (D-94): an app says whether a person signed in at its issuer may build in the studio for a scope. An app offers the contract in its model; the offer's keys are seated for the offering module's system principal, and only for a contract the platform calls (`PLATFORM_CALLED_CONTRACTS`). The deployment answers the platform at `/internal/platform-contract` (`answerPlatformContractLocal` on both hosts); the control plane asks at `/internal/builder/studio-builder` (`ControlPlaneClient.studioBuilder`), and the studio keeps an answer at most 300 seconds. All behind `STUDIO_TENANT_SIGN_IN`, set in no environment.

### Patch Changes

- Updated dependencies [be34991]
- Updated dependencies [6ce4608]
- Updated dependencies [16bd071]
- Updated dependencies [e326f84]
  - @substrat-run/contracts@0.253.0

## 0.15.0

### Minor Changes

- 7746a8f: The studio can ask for its sign-in at the issuer a scope signs in at (D-94), naming the tenant and the scope: `POST /internal/builder/studio-sign-in` (`ControlPlaneClient.studioSignIn`, `studioSignInFor` in control-plane-api), off until `STUDIO_TENANT_SIGN_IN` names the studio's hostname. A managed tenant's scope reap also removes the studio's client at its manager's auth-servers.

### Patch Changes

- Updated dependencies [586b68e]
- Updated dependencies [9b4fb38]
- Updated dependencies [95ead02]
- Updated dependencies [5b27b96]
  - @substrat-run/contracts@0.252.0

## 0.14.15

### Patch Changes

- Updated dependencies [f44afc9]
- Updated dependencies [89b0727]
- Updated dependencies [22ca6c0]
- Updated dependencies [00afcf5]
- Updated dependencies [cb9640e]
  - @substrat-run/contracts@0.251.0

## 0.14.14

### Patch Changes

- Updated dependencies [a0dce40]
- Updated dependencies [7a8debb]
- Updated dependencies [b1e5c87]
- Updated dependencies [08d3799]
- Updated dependencies [2896605]
- Updated dependencies [91b625f]
- Updated dependencies [60e2c97]
  - @substrat-run/contracts@0.250.0

## 0.14.13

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
- Updated dependencies [9ec8648]
- Updated dependencies [252161a]
- Updated dependencies [e6ec6c9]
  - @substrat-run/contracts@0.249.0

## 0.14.12

### Patch Changes

- Updated dependencies [2fd5b6f]
  - @substrat-run/contracts@0.248.0

## 0.14.11

### Patch Changes

- Updated dependencies [2af1c05]
- Updated dependencies [2b7a4dc]
- Updated dependencies [5b670f6]
- Updated dependencies [af3f2f3]
- Updated dependencies [c223c24]
  - @substrat-run/contracts@0.247.0

## 0.14.10

### Patch Changes

- Updated dependencies [d504f6a]
  - @substrat-run/contracts@0.246.0

## 0.14.9

### Patch Changes

- Updated dependencies [5054c19]
- Updated dependencies [353ad2b]
  - @substrat-run/contracts@0.245.0

## 0.14.8

### Patch Changes

- Updated dependencies [88eafb3]
- Updated dependencies [7c6b266]
- Updated dependencies [8d25208]
- Updated dependencies [ec0b09a]
- Updated dependencies [7740fd7]
- Updated dependencies [f650b58]
- Updated dependencies [5b732ab]
- Updated dependencies [9ea4990]
  - @substrat-run/contracts@0.244.0

## 0.14.7

### Patch Changes

- Updated dependencies [64e5134]
- Updated dependencies [feaa989]
- Updated dependencies [9b11546]
  - @substrat-run/contracts@0.243.0

## 0.14.6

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
  - @substrat-run/contracts@0.242.0

## 0.14.5

### Patch Changes

- Updated dependencies [ee5c6c5]
- Updated dependencies [56ec35d]
- Updated dependencies [14c8946]
- Updated dependencies [ae00aed]
- Updated dependencies [eaebbfa]
- Updated dependencies [647fe27]
- Updated dependencies [fa4b20b]
- Updated dependencies [a960fd0]
- Updated dependencies [0f46b43]
  - @substrat-run/contracts@0.241.0

## 0.14.4

### Patch Changes

- Updated dependencies [46f1028]
- Updated dependencies [7ada012]
- Updated dependencies [a656ccd]
- Updated dependencies [059f0e6]
  - @substrat-run/contracts@0.240.0

## 0.14.3

### Patch Changes

- Updated dependencies [902ac00]
- Updated dependencies [1fd6619]
- Updated dependencies [f23ca92]
- Updated dependencies [01b36d3]
  - @substrat-run/contracts@0.239.0

## 0.14.2

### Patch Changes

- b1b81e4: A store driver's first rollout, and one after a deploy changed its registration, now waits for a person's attestation (`store-driver rebuild --deploy-finished`) on every control plane: the `deployAttestation` option and the hosted `STORE_ROLLOUT_ATTESTATION` setting are gone, and the status read always reports the gate `enforced`. A rollback is still never held.
- Updated dependencies [e3a6b75]
- Updated dependencies [3cfd5e1]
- Updated dependencies [f7f9233]
- Updated dependencies [53795e9]
- Updated dependencies [79bc39d]
- Updated dependencies [b5b3fdf]
- Updated dependencies [edebe33]
- Updated dependencies [ee54a04]
- Updated dependencies [bfd7658]
- Updated dependencies [3b08edb]
  - @substrat-run/contracts@0.238.0

## 0.14.1

### Patch Changes

- Updated dependencies [df6a191]
- Updated dependencies [dbb7b4f]
  - @substrat-run/contracts@0.237.0

## 0.14.0

### Minor Changes

- 895ab40: `GET /store-drivers/:driver` reports where the first-rollout attestation gate stands for the driver's next rollout (`deployAttestation`), judged by the same function the gate uses, whether or not it is enforced; `substrat store-driver status` prints it as one line.

### Patch Changes

- Updated dependencies [e15f2ae]
  - @substrat-run/contracts@0.236.0

## 0.13.12

### Patch Changes

- Updated dependencies [2f55e01]
- Updated dependencies [5928fc6]
- Updated dependencies [3015eff]
- Updated dependencies [30a6a69]
- Updated dependencies [83f01d3]
- Updated dependencies [009aec8]
  - @substrat-run/contracts@0.235.0

## 0.13.11

### Patch Changes

- Updated dependencies [0cd0ce5]
- Updated dependencies [dbb0db4]
- Updated dependencies [cf6b19a]
- Updated dependencies [6330a09]
- Updated dependencies [fe47c84]
  - @substrat-run/contracts@0.234.0

## 0.13.10

### Patch Changes

- Updated dependencies [afbf6a0]
- Updated dependencies [469e099]
  - @substrat-run/contracts@0.233.0

## 0.13.9

### Patch Changes

- Updated dependencies [96a37a4]
  - @substrat-run/contracts@0.232.0

## 0.13.8

### Patch Changes

- Updated dependencies [33fcd4c]
- Updated dependencies [5df48d4]
- Updated dependencies [eb876b3]
- Updated dependencies [fedc0b9]
- Updated dependencies [f51992b]
  - @substrat-run/contracts@0.231.0

## 0.13.7

### Patch Changes

- Updated dependencies [aa83d58]
  - @substrat-run/contracts@0.230.0

## 0.13.6

### Patch Changes

- Updated dependencies [3c6fc24]
- Updated dependencies [ac408ee]
- Updated dependencies [560f4b5]
  - @substrat-run/contracts@0.229.0

## 0.13.5

### Patch Changes

- Updated dependencies [771d729]
  - @substrat-run/contracts@0.228.0

## 0.13.4

### Patch Changes

- Updated dependencies [0bb7447]
  - @substrat-run/contracts@0.227.0

## 0.13.3

### Patch Changes

- Updated dependencies [5417126]
- Updated dependencies [466355b]
- Updated dependencies [757a159]
- Updated dependencies [741944d]
- Updated dependencies [3722dcf]
- Updated dependencies [b8db919]
- Updated dependencies [3dfbdc0]
  - @substrat-run/contracts@0.226.0

## 0.13.2

### Patch Changes

- Updated dependencies [7560d7e]
- Updated dependencies [c5172a4]
  - @substrat-run/contracts@0.225.0

## 0.13.1

### Patch Changes

- Updated dependencies [9fb1665]
- Updated dependencies [8803a2e]
- Updated dependencies [f35dee5]
  - @substrat-run/contracts@0.224.0

## 0.13.0

### Minor Changes

- 4672ad5: A key granted after an install was provisioned now reaches the install's scope when the vertical keeps no owner of record. The reconcile that the sweep and `substrat scope provision` run for such a vertical refreshes the scope's entitlements, but only where the scope already enforces them. A scope's health answer now carries the keys projected into it. `substrat scope status` lists them next to the workspace's keys and names any difference, and `substrat entitlements grant` and `revoke` say how to apply the change to running installs (#3721).
- 74f641d: A prod promote of a release that changes which entitlement key its installs grant (one key dropped, another added) is now refused while a workspace it would move holds only the old key, because every operation of that workspace's installs would answer `not_found` afterwards. The refusal names the `substrat entitlements grant` that clears each workspace the caller may see. `acknowledge.entitlementChange` (`substrat promote --ack-entitlement-change`) promotes anyway (#3721).

### Patch Changes

- Updated dependencies [ac7d2b2]
- Updated dependencies [74f641d]
- Updated dependencies [21c6884]
- Updated dependencies [ded5691]
- Updated dependencies [2bb922f]
  - @substrat-run/contracts@0.223.0

## 0.12.3

### Patch Changes

- Updated dependencies [1641e0e]
- Updated dependencies [4679062]
  - @substrat-run/contracts@0.222.0

## 0.12.2

### Patch Changes

- Updated dependencies [1bbc33e]
- Updated dependencies [72ae27c]
- Updated dependencies [5b5400d]
- Updated dependencies [b38a31b]
- Updated dependencies [c860c25]
- Updated dependencies [5c87f3b]
- Updated dependencies [fde5b4a]
  - @substrat-run/contracts@0.221.0

## 0.12.1

### Patch Changes

- Updated dependencies [5d5f3ed]
- Updated dependencies [289cd2f]
- Updated dependencies [1aa89fd]
  - @substrat-run/contracts@0.220.0

## 0.12.0

### Minor Changes

- 7bea491: An earlier major of a listed app takes additive releases on its own script (K-65, #3539). The promote names the major (`earlierMajor`, `substrat promote --earlier-major <N>`), and the version's label must be in it. Every gate is judged against the version that major's script runs, in place of prod's: the ranking within the major, the strand gate and the scope types over the installs on that script, the review binding, both checkpoints and the export breaks. The release moves neither `prod` nor the newest major. The control plane uploads it onto that major's script in place, and records it on that major's entry alone, compare-and-set on what the release read. A release into an earlier major that does not name it is still refused with `earlier_major_release`, and its refusal now says how to name it.
  Kernel: `HostAdmin.promoteVersion`'s `earlierMajor`, `setVerticalServing`'s `earlierMajor`, `earlierMajorReleaseTarget`, `releasedEarlierMajorJson`. Control-plane client: `promoteChannel`'s `earlierMajor`, `PromoteResult.earlierMajor`.
- 06d2e26: The home scope (#3625, K-64): every (tenant, app, environment) has one, and `HostAdmin.homeScopeOf(tenant, app, environment?)` finds it without a scope id. Production's is the app's earliest live install in the tenant, so an existing install is its home scope with nothing to change; a named environment's is its own preview. An install (`install: true` on a provision, `POST /scopes` and the client, set by the dashboard's install and a manager's `provision-tenant`) is refused with `conflict` while the tenant already has the app's home scope. A new typed scope that names no parent is provisioned as a child of the home scope, and `provision-child` takes `parent: 'home'`. Nothing is moved into the home scope.

### Patch Changes

- Updated dependencies [53a581f]
- Updated dependencies [06cf84b]
- Updated dependencies [69c325b]
- Updated dependencies [f8dc58a]
- Updated dependencies [cf0db46]
- Updated dependencies [232fb4b]
- Updated dependencies [fadc634]
- Updated dependencies [06d2e26]
- Updated dependencies [652bcd2]
- Updated dependencies [0b9b689]
- Updated dependencies [d7e511e]
- Updated dependencies [7c1076e]
- Updated dependencies [f4e617e]
- Updated dependencies [7511bed]
  - @substrat-run/contracts@0.219.0

## 0.11.1

### Patch Changes

- Updated dependencies [c35d74d]
- Updated dependencies [2ede5c9]
- Updated dependencies [70ec2b4]
- Updated dependencies [160b373]
- Updated dependencies [8cfaf7c]
- Updated dependencies [f1c0632]
- Updated dependencies [05279ae]
  - @substrat-run/contracts@0.218.0

## 0.11.0

### Minor Changes

- 47b178c: A listed app's new major is served from a script of its own, beside the major it supersedes (K-65, #3539 part 2). The control plane's promote uploads it as a fresh script, `<stem>_m<major>`, and records the script the app was served from as an earlier major, with its end date: 90 days after the new major's first serve, or the later date stated with `substrat promote --earlier-major-ends <date>` (`earlierMajorEndsAt`). Every install of the earlier major stays on its script, with its data, and dispatches under that version's outbound hosts, peer calls and stores; new installs are born on the new major. An app that never releases a second major keeps its one script and name. This lifts the `new_major_unserved` refusal for a version the control plane can serve that way; a release into an earlier major than prod's is refused with `earlier_major_release`.
  Contracts: `Vertical.earlierMajors`, `earlierMajor`, `MAJOR_END_MIN_DAYS`, and `VerticalServingState.earlier`. Kernel: `HostAdmin.promoteVersion`'s `servesMajors`, `setVerticalServing`'s `supersede`, `ServingPointer.earlier`, `majorEndsAt`, `majorEndRefusal`, `earlierMajorsOf`, `supersededMajorsJson`, `SCRIPT_SERVING_VERSION_SQL`, `ON_EARLIER_MAJOR_SQL`, `EARLIER_MAJOR_RELEASE_REASON`. Control-plane client: `promoteChannel`'s `earlierMajorEndsAt`. Control-plane API: `majorServingRefFor`.

### Patch Changes

- Updated dependencies [fd1e996]
- Updated dependencies [18dfdd1]
- Updated dependencies [03cfce7]
- Updated dependencies [eca063b]
- Updated dependencies [5a7c352]
- Updated dependencies [d99ca35]
- Updated dependencies [7585f4b]
- Updated dependencies [d3fd2fe]
- Updated dependencies [d8fbc54]
- Updated dependencies [ad571cd]
- Updated dependencies [2997564]
- Updated dependencies [47b178c]
- Updated dependencies [a7adfc9]
  - @substrat-run/contracts@0.217.0

## 0.10.1

### Patch Changes

- Updated dependencies [0c989be]
- Updated dependencies [dd02b09]
- Updated dependencies [2f73fad]
- Updated dependencies [da60535]
- Updated dependencies [33d7f4e]
- Updated dependencies [80a2aa4]
- Updated dependencies [ac1eb7b]
  - @substrat-run/contracts@0.216.0

## 0.10.0

### Minor Changes

- 508692d: `substrat dev` reaches real Workers AI through your `substrat login`: a project with `usesModels` gets a loopback relay over short-lived, workspace-scoped model access, and no Cloudflare token (#3420). The control plane issues that access and files each call on the workspace's model usage ledger; the client gains `issueModelAccess()`; the template's agent rules say so.
- 5f58671: A store-driver approval names the release's foundation version beside its schema (#3175). This is for a driver that rewrites its level-0 foundation in place when it wakes a store. `substrat store-driver approve` takes `--foundation <n>`, the approval records it and keeps it fixed for those bytes, and the approval result and `store-driver status` show it beside the current good release's. `substrat.selfcheck` may answer `foundation`, and the canary refuses a release whose reported foundation differs from the approved one. A rollout, rollback, return or script build that would lower the foundation a script runs is refused, as it is for the schema. A driver with no foundation leaves the field out.

### Patch Changes

- Updated dependencies [c4253aa]
- Updated dependencies [d923f9b]
- Updated dependencies [0516ad7]
- Updated dependencies [5db4c15]
- Updated dependencies [1c3b47f]
- Updated dependencies [5f58671]
- Updated dependencies [cc4a402]
- Updated dependencies [7dcef43]
  - @substrat-run/contracts@0.215.0

## 0.9.14

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0

## 0.9.13

### Patch Changes

- Updated dependencies [b6ac54e]
  - @substrat-run/contracts@0.213.0

## 0.9.12

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/contracts@0.212.0

## 0.9.11

### Patch Changes

- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0

## 0.9.10

### Patch Changes

- Updated dependencies [5c87d2a]
  - @substrat-run/contracts@0.210.0

## 0.9.9

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0

## 0.9.8

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0

## 0.9.7

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0

## 0.9.6

### Patch Changes

- Updated dependencies [5244ed9]
- Updated dependencies [03d8f69]
- Updated dependencies [866be58]
  - @substrat-run/contracts@0.206.0

## 0.9.5

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0

## 0.9.4

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0

## 0.9.3

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0

## 0.9.2

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0

## 0.9.1

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0

## 0.9.0

### Minor Changes

- f648aa8: One WooCommerce product or order that cannot land no longer stops everything after it. A row the connector cannot read faithfully (a decimal-comma price, a stock count that is not a number) is skipped at once; any other failure on one record holds only its own walk, for three passes, before it is skipped too, and orders keep landing meanwhile. Skipped records are kept with their error, tried again hourly, and cleared when they land. The connection's activity reads "stalled at product 123" or "synced — 2 skipped", with each record's error. `listBindings({ …, health: true })` in `@substrat-run/vertical-host` answers each binding's health — the records it waits at and the ones it skipped — and lists the tenant's connections bound to the scope too, marked `owner: 'tenant'`. The `connectionBindingHealth` schema is in `@substrat-run/contracts`, and `ConnectionScopeBinding` in `@substrat-run/control-plane-client` may carry it.

### Patch Changes

- Updated dependencies [53679f8]
- Updated dependencies [5f0276e]
- Updated dependencies [d08db0d]
- Updated dependencies [f648aa8]
  - @substrat-run/contracts@0.200.0

## 0.8.1

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0

## 0.8.0

### Minor Changes

- 67d3b63: `substrat promote --review-only` reads what a promote to prod would change without promoting, and `substrat status` shows what prod serves, the promote waiting and what it needs, previews and recent failures; a builder may now read a promote's impact before promoting.
- e52951e: `substrat changes` lists a vertical's open changes, whichever provider holds them: its GitHub pull requests, or a studio project's chat branches, each with its checks and its preview (`GET /verticals/:slug/changes`, for a builder and the dashboard's team credential alike). A repository that cannot be read answers why instead of failing, and checks the GitHub App may not read show as `unknown` with the reason.

### Patch Changes

- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [70d8dc5]
- Updated dependencies [f57381d]
- Updated dependencies [e52951e]
  - @substrat-run/contracts@0.198.0

## 0.7.0

### Minor Changes

- 361c67b: The builder studio can run a preview on a copy of the installed app's production data, beside the sample-data one (#3108). A fork of production data asked for by a credential that names a person, as the studio's and the dashboard's do, now needs that person to be the app's owner, or to hold every role the owner holds in the app itself. `GET /verticals/:slug/previews/fork-check` says whether a fork would be admitted and why not, and the studio's membership read carries the login's principal in each team.

### Patch Changes

- Updated dependencies [2fd76c2]
  - @substrat-run/contracts@0.197.0

## 0.6.18

### Patch Changes

- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0

## 0.6.17

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0

## 0.6.16

### Patch Changes

- Updated dependencies [0dab770]
  - @substrat-run/contracts@0.194.0

## 0.6.15

### Patch Changes

- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0

## 0.6.14

### Patch Changes

- @substrat-run/contracts@0.192.0

## 0.6.13

### Patch Changes

- @substrat-run/contracts@0.191.0

## 0.6.12

### Patch Changes

- Updated dependencies [de51bee]
  - @substrat-run/contracts@0.190.0

## 0.6.11

### Patch Changes

- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/contracts@0.189.0

## 0.6.10

### Patch Changes

- Updated dependencies [da48705]
  - @substrat-run/contracts@0.188.0

## 0.6.9

### Patch Changes

- Updated dependencies [c31c3d6]
  - @substrat-run/contracts@0.187.0

## 0.6.8

### Patch Changes

- Updated dependencies [589ae99]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0

## 0.6.7

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0

## 0.6.6

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0

## 0.6.5

### Patch Changes

- Updated dependencies [aa567d3]
  - @substrat-run/contracts@0.183.0

## 0.6.4

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0

## 0.6.3

### Patch Changes

- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0

## 0.6.2

### Patch Changes

- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0

## 0.6.1

### Patch Changes

- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0

## 0.6.0

### Minor Changes

- dff2043: A push judges its scope stores by the driver registry of the control plane it talks to (#2813): `GET /store-drivers?vertical=` returns the registry as that vertical is judged by it, and `substrat push --store-drivers <file.json>` (also on `--check`) judges by a registry of your own.

### Patch Changes

- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0

## 0.5.5

### Patch Changes

- dcaad5c: The store-driver rollout result type carries `remaining`, the verticals not walked yet, which the control plane already returned.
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

## 0.5.4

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

## 0.5.3

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0

## 0.5.2

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0

## 0.5.1

### Patch Changes

- @substrat-run/contracts@0.173.0

## 0.5.0

### Minor Changes

- d901b9a: `substrat entitlements list|grant|revoke` manages a workspace's entitlement keys (grant takes `--plan`, `--expires`, `--quota`); the client gains `revokeEntitlement` and path-encodes a key containing a slash.

### Patch Changes

- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
  - @substrat-run/contracts@0.172.0

## 0.4.2

### Patch Changes

- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0

## 0.4.1

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0

## 0.4.0

### Minor Changes

- 3e1c96e: A failed control-plane call exposes the request id the plane stamped (`ControlPlaneError.requestId`), and the CLI prints it as a `request id:` line after the error.

### Patch Changes

- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/contracts@0.169.0

## 0.3.19

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0

## 0.3.18

### Patch Changes

- 280f175: - A connection binding declares the kind of data it lands, and a Fortnox binding is either a ledger or a supplier-invoice binding; one scope holds one kind, and the ledger sweep reports a supplier-invoice binding as unsupported instead of syncing it (#2706).
  - The automatic landing pass writes a Fortnox or Planima binding after it has validated the declaration, and grants the connection's permission right after (#2706).
  - A store driver registration carries its isolation basis, and every store-driver release reader takes the approved release instead of a compiled pin (#2707, #2713).
  - A mail-sending connection's verified senders are data: the control-plane API lists them (`GET …/connections/:id/senders`, and `mailSenders` on the connection's detail) and sends a test message through the connection (#2714).
  - `ControlPlaneBuilderClient.rollOutStoreDriver` documents that it rolls out an approved release (#2713).
  - The dev issuer answers a refused `/dev/token` request as `application/problem+json` (#2711).
- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0

## 0.3.17

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0

## 0.3.16

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0

## 0.3.15

### Patch Changes

- Updated dependencies [170078f]
- Updated dependencies [3225234]
- Updated dependencies [0b19237]
- Updated dependencies [1e5a5af]
  - @substrat-run/contracts@0.164.0

## 0.3.14

### Patch Changes

- Updated dependencies [2eedfee]
  - @substrat-run/contracts@0.163.0

## 0.3.13

### Patch Changes

- Updated dependencies [7d71f13]
  - @substrat-run/contracts@0.162.0

## 0.3.12

### Patch Changes

- Updated dependencies [7d34c2c]
- Updated dependencies [8bb7be5]
- Updated dependencies [81a07aa]
- Updated dependencies [14ce171]
  - @substrat-run/contracts@0.161.0

## 0.3.11

### Patch Changes

- Updated dependencies [8e8af88]
- Updated dependencies [f0b5904]
- Updated dependencies [763957c]
- Updated dependencies [361136b]
- Updated dependencies [dc3b911]
- Updated dependencies [a283098]
- Updated dependencies [95bdb79]
- Updated dependencies [69868f3]
- Updated dependencies [ee05879]
- Updated dependencies [78a0c96]
- Updated dependencies [09c081a]
- Updated dependencies [ecbed6e]
- Updated dependencies [bc36021]
- Updated dependencies [286f3b4]
- Updated dependencies [5f75359]
- Updated dependencies [bc629db]
  - @substrat-run/contracts@0.160.0

## 0.3.10

### Patch Changes

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0

## 0.3.9

### Patch Changes

- @substrat-run/contracts@0.158.0

## 0.3.8

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0

## 0.3.7

### Patch Changes

- Updated dependencies [c5052f9]
- Updated dependencies [1344288]
  - @substrat-run/contracts@0.156.0

## 0.3.6

### Patch Changes

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
  - @substrat-run/contracts@0.155.0

## 0.3.5

### Patch Changes

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0

## 0.3.4

### Patch Changes

- @substrat-run/contracts@0.153.0

## 0.3.3

### Patch Changes

- Updated dependencies [482e9b7]
  - @substrat-run/contracts@0.152.0

## 0.3.2

### Patch Changes

- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
  - @substrat-run/contracts@0.151.0

## 0.3.1

### Patch Changes

- Updated dependencies [52cc41f]
- Updated dependencies [9024575]
- Updated dependencies [5f77e74]
  - @substrat-run/contracts@0.150.0

## 0.3.0

### Minor Changes

- 9ae6644: The code that backs a scope store is now called its **driver** (K-53), where it was its kind. This is a clean break with no alias. No driver has been registered yet, so no push could declare a scope store and no store script was ever uploaded. Nothing deployed depends on the old names.

  - **Declaration:** `runtimeNeeds.scopeStores: [{ binding, driver }]`. A declaration that still spells `kind` is refused with `scopeStores[].kind was renamed driver`, by the manifest parser and so by `substrat push`. A scope dump's `stores[].driver` is the same: a dump store that still spells `kind` is refused with the rename named, and a dump with no stores loads unchanged.
  - **Contracts:** `storeKindId` → `storeDriverId`, `STORE_KINDS` → `STORE_DRIVERS`, `STORE_KIND_ID` → `STORE_DRIVER_ID`, `storeKindRegistration` → `storeDriverRegistration` (its field `kind` → `driver`), `StoreKindRelease*` → `StoreDriverRelease*`, `storeKindReleaseDigest` → `storeDriverReleaseDigest`. The admin actions are `uploadStoreDriverRelease`, `rollOutStoreDriver` and `rollBackStoreDriver`. The three old names stay readable as `HISTORIC_ADMIN_ACTIONS`, so an existing log still parses, and no host writes them.
  - **Kernel and adapters:** the `HostAdmin` methods are `recordStoreDriverRelease`, `getStoreDriverRelease`, `storeDriverState`, `storeDriverDeclarations`, `holdStoreDriver`, `releaseStoreDriverHold`, `beginStoreDriverRollout` and `finishStoreDriverRollout`, and each takes `driver`. `ScopeStoreRunner.kind` is `driver`, and the host option `scopeStores.kinds` is `scopeStores.drivers`. The directory tables are `store_driver_releases`, `store_driver_rollouts`, `store_driver_current` and `store_driver_holds`, keyed by `driver`, and `vertical_scope_stores.kind` is `driver`. A directory built before the rename is moved onto these names on its next start, rows kept. A directory that ran the older code again (a rollback) holds both names: the start drops the name that holds no rows, and the one holding rows ends under the new name. When both hold rows, both are left as they are, and the start logs a line naming the tables and the remedy: restore a directory dump taken before the older code ran again, or export the `store_kind_*` rows, carry over any still wanted, and drop the `store_kind_*` tables by hand. Until then a directory dump of it is refused at restore. A directory restore maps an older dump's names the same way, leaves out an empty duplicate, and refuses a dump in which both names hold rows.
  - **Control plane:** the routes are `/store-drivers/:driver`, `/store-drivers/:driver/releases`, `/store-drivers/:driver/rollouts` and `/store-drivers/:driver/rollback`. The builder client's methods are `getStoreDriver`, `uploadStoreDriverRelease`, `rollOutStoreDriver` and `rollBackStoreDriver`.
  - **CLI:** `substrat store-kind … --kind <kind>` is now `substrat store-driver … --driver <driver>`. The old command and the old flag each exit naming the new one.
  - **Release bundles:** a release bundle's package is `driver_<name>/` instead of `kind_<name>/`. The store entry's import placeholder is `__SUBSTRAT_STORE_DRIVER__`.

  What did not change: a store script is still `substrat-store-<driver>-<vertical>`, with the driver id in the same position and the same `[a-z0-9]+` grammar, and its canary script is still `substrat-store-<driver>--canary`. Release bytes are still stored under `<driver>/<sha256>`. Both strings keep the shape they had, because the driver id is the value the kind id was. `tenantStores: [{ binding, kind: 'relational' | 'blob' }]` is a different concept, and it keeps its `kind`.

### Patch Changes

- b190e40: A Microsoft 365 connection can read and write files in one Teams channel's folder of the tenant's SharePoint site (#2101).

  `@substrat-run/connector-microsoft365`: `bindMicrosoft365Scope` binds a scope to one folder, named by its drive path under the site's default document library and held by its item id from then on. A vertical writes by emitting `microsoft365.channel-files-requested` (`microsoft365FilesRequested`: a `directory` under the folder, up to 20 `files` by attachment id with each attachment's `size`, and a required `conflict` of `replace`, `rename` or `fail`). Files are at most 50 MB each and 100 MB per event, checked on the declared sizes before any byte is read (a declaration that is not the attachment's own size is refused once that attachment is read, since the platform hands over its bytes whole), and an attachment may be named once. The dispatch uploads the files one at a time, in one request up to 4 MB and by upload session above, and keeps a ledger keyed on the event id. A redelivery takes an existing file as its own only when this app wrote it and its size and QuickXorHash are the bytes being sent. A `rename` conflict uses a suffix derived from the event, never one Graph picks. `sweepMicrosoft365Files` follows the library's change feed a page at a time, saving where the next page starts after each landed page and stopping at a page budget per call (`SYNC_PAGES_PER_CALL`); a folder newly inside has its children read a page at a time under the same budget. A held item the feed does not account for (one a full pass never presents, or one a page shows somewhere it cannot place) is looked up in the drive on its own before anything lands for it, under its own budget (`SYNC_VERIFY_PER_CALL`). An item is deleted only on an answer about that item: its own deleted facet in the feed, or its own lookup finding nothing; never on a folder above it or a re-read's silence. A transient lookup error stops the pass with nothing deleted; a refusal that will not pass by itself (400, 403, an enclosing folder that cannot be read) keeps the item held, lets the pass finish, and is counted in `lastSync.unplaced`. It is asked again only on a later full pass or when the feed mentions it again, at most `MAX_UNPLACED_ATTEMPTS` times; after that it stays held as last seen, never deleted, until the scope is bound again, which clears the refusals and starts a full pass. A folder's own answer lands even while it still holds such items, which stay held. It lands each change in the folder through the binding's operation as the connection (`microsoft365ChannelChange`: `upsert`, `content` and `delete`), at least once and keyed by item id, with file contents uploaded as attachments on the entity the operation names. A path outside the folder is refused before Graph is called. Items outside the folder are never stored or logged. A deleted folder makes the binding refuse rather than fall back to the library root, and an unbind or re-bind during a pass is never written over. `registerMicrosoft365FilesConnector` and `declareMicrosoft365FilesConnector` register the dispatch on a host that runs it, or for routing only on one that does not.

  `@substrat-run/control-plane-api`: the connection bindings route takes a `folder` for a Microsoft 365 connection, and only for one. `@substrat-run/contracts`: the binding audit entry carries it. `@substrat-run/control-plane-client`: `ConnectionScopeBindingInput` gains an optional `folder`. `@substrat-run/cli`: `substrat connection bind` takes `--folder`.

- c7eb5fa: A promote acknowledgement now answers one review. The review a promote shows is computed against the version prod points at when it is read, and a promote by someone else in between used to leave the acknowledgement standing for a diff that was no longer the one applied. The migrations read (`/versions/:id/migrations?base=`) now answers a `review` binding beside the diff it shows: the base version and a digest of the stored rows the review was computed from (each side's id, permission and migration digests, and every stored migration with its declared moves and discards). A promote carries it as `acknowledge.review`, and the control plane recomputes the digest from its own rows and refuses, as `precondition_failed` with reason `promote_review_stale`, when prod no longer points at that base or the digest differs. The sent digest is only compared, never read as the diff. The channel pointer now moves by compare-and-set, in one transaction with its history row: of two promotes judged against the same base, one moves the channel and the other is refused as stale and records nothing, where both used to land.

  **Behaviour change:** a migration acknowledgement without a binding is refused when the migration digest moved (`precondition_failed`, reason `promote_review_unbound`), because it is the acknowledgement that lets a migration, and any data loss it declares, reach live data. An older `substrat promote --ack-migrations` is refused that way, and the refusal says to upgrade to a CLI release whose `substrat promote` supports `--review` (this one). A permission-only acknowledgement without one is still honoured, so an older client keeps promoting where no migration changes; a binding, when sent, covers the permission diff too.

  `substrat promote` prints a `--review <token>` with every refusal that prints the diffs, and takes it back with `--review`; a stale or unbound refusal prints the diffs as they stand now, with the new token. The dashboard's promote dialog sends the binding with every promote, and when prod moved it reads the review again and asks again from scratch, saying so, with nothing ticked carried over. The console's promote dialog binds its acknowledgement to the review it read and, refused as stale, reloads the channel and shows the new review. The refusal's header line in `substrat promote` now quotes a version id that is not a plain id, as the migration listing already did.

- 439efc1: A scope rebind's migration acknowledgement now answers one review, as a promote's does. `GET /tenants/:tenantId/scopes/:scopeId/rebind-review?vertical=<target>` returns what the rebind would apply: the target vertical's serving version over the version the scope is bound to, each migration with its SQL and declared moves and discards. Beside it is a `review` binding: the scope's bound version, and a digest of both sides' stored rows that is taken under its own tag, so a promote's binding is never accepted as a rebind's, or the reverse. `POST …/rebind-vertical` takes it as `acknowledge.review`. The control plane recomputes the digest from its own rows and refuses with `precondition_failed`, reason `rebind_review_stale`, when the scope is no longer bound to that version or a promote on either vertical has moved what the review showed. The read follows exactly the rebind's own visibility. It is one shared rule: a workspace credential needs to be able to read both verticals (its own, or a listed one), and everything else answers the same 404, for the read and for the rebind. The migration SQL itself is shown only to staff and to an owner of both verticals; anyone else gets `migrations: null` and `migrationsWithheld: true`, with the digests-differ fact and the binding, so a workspace can still acknowledge and rebind onto a listed vertical.

  A rebind now moves the scope's route and its version pointer in one write. That write is conditional on the scope still being bound to the judged version and on the target still serving the judged version, on both adapters (`bindScopeVersion` gains the additive options `servingRef` and `expectedServing`). Before, these were two writes, and a promote on the target landing between them left the route on the new script and the pointer on the old vertical. A promote that lands while the data is being copied now refuses the rebind as stale; the scope keeps serving from where it was, and both copies are kept.

  **Behaviour change:** an `ackMigrations` without a binding is refused when the two migration digests differ (`precondition_failed`, reason `rebind_review_unbound`). The refusal says to upgrade to a CLI release whose `substrat scope rebind` supports `--review`, which this one does. `substrat scope rebind` prints the migrations and a `--review <token>` with every digest, stale or unbound refusal, and takes it back with `--review`. The dashboard's and the console's Move dialogs now read the review before they ask and show the migrations. They send each install's binding, and when a version changes under them they read the review again and ask again from scratch.

- d6ba289: Scope stores: a key revocation or a store entry fix now reaches every store script without a push (#2309).

  - **Control plane:** what the platform builds every store script from (both key lists, the entry, its verifier and the compatibility flags) is one digest, `storePlatformFingerprint`. The scheduled pass rebuilds every existing store script whose build is older than it, at the release the script already runs, and never moves a script to another release or creates one. Each pass walks a bounded number of scripts (`STORE_REBUILD_SUBREQUESTS`, default 500 subrequests, 5 a script) from a per-driver cursor and resumes there on the next pass. It runs under the shared hold a push takes, so a rollout or rollback excludes it and a paused rollout keeps its scripts where they are. A script it could not rebuild is retried on every pass and recorded as an ops failure. A finished walk is walked again a day later. A walk that finished within an hour of new lists appearing is walked again after that hour and reads as `settling` until then, because a control plane still serving the older lists during a deploy can upload a script after the walk read it. The window is `STORE_REBUILD_SETTLE_MINUTES` (60 by default), and status prints when the lists were first walked towards and when the next automatic walk is. Only a walk that began after the window proves the fleet current. `substrat store-driver rebuild --deploy-finished` lets a person attest that no control-plane deploy is rolling out, so the walk that run starts proves it once done; the attestation is audited. A re-walk at lists already proved reads `current (re-verifying)` until a script fails. A vertical whose stores cannot be named is walked by its script's name, so it counts as a failure only if its script exists and cannot be rebuilt.
  - **API and CLI:** `GET /store-drivers/:driver` adds `rebuild`: whether every script is current, and the scripts that may not be. `POST /store-drivers/:driver/rebuild` runs a pass now, for a person only (as the other release writes), audited as `rebuildStoreDriver`. `substrat store-driver rebuild --driver <driver>` calls it, and `store-driver status` prints the rebuild's state.
  - **Kernel and adapters:** a `store_driver_rebuilds` directory table and three `HostAdmin` methods (`storeDriverRebuild`, `claimStoreDriverRebuild`, `advanceStoreDriverRebuild`), plus `recordStoreDriverRebuildRun` for the audit row. The row's lease keeps two passes from walking one driver at once. A new fingerprint restarts the walk.
  - **Runbook:** `secrets/store-keys.md` says how long the rebuild takes for a fleet size. It also says that an old key counts as revoked only once `store-driver status` reads `scripts: current`.

- Updated dependencies [0292dc0]
- Updated dependencies [b190e40]
- Updated dependencies [eda31d1]
- Updated dependencies [af096c6]
- Updated dependencies [39ccfea]
- Updated dependencies [6f5f12b]
- Updated dependencies [c7eb5fa]
- Updated dependencies [1df1b93]
- Updated dependencies [439efc1]
- Updated dependencies [3025154]
- Updated dependencies [9ae6644]
- Updated dependencies [d6ba289]
- Updated dependencies [2e503da]
- Updated dependencies [3608db6]
- Updated dependencies [9ceb545]
  - @substrat-run/contracts@0.149.0

## 0.2.0

### Minor Changes

- a8b0842: Add a staff/service API and `substrat connection bind|bindings` for existing Planima and Fortnox connections. Verify the landing permission in the serving scope before binding, reject copy or mismatched-vertical targets, and audit binding changes. Read hosted connector permissions from the serving deployment rather than the control plane's placeholder scope. This door does not grant new authority or change sweep cadence.

### Patch Changes

- a9cbb6d: A scope-store kind's release is stored, canaried and rolled out by a person (#2300). `substrat store-kind upload` stores a kind's package under its sha256, before or after its pin lands; `rollout` canaries a pinned release on the platform's own object through every reserved operation, then moves every vertical that declared the kind, holding the kind against pushes while it does; `rollback` returns to the immediately previous good release. A failure returns the verticals already moved. Each pin now names the `schema` its release migrates to, and no move lowers it.
- Updated dependencies [ad3ca19]
- Updated dependencies [c4a0352]
- Updated dependencies [f855218]
- Updated dependencies [a8b0842]
- Updated dependencies [00253e0]
- Updated dependencies [a9cbb6d]
- Updated dependencies [1bf5425]
  - @substrat-run/contracts@0.148.0

## 0.1.12

### Patch Changes

- 7a1ab65: An app that keeps no owner of record (no `resolveOwner` hook) now receives what each new version declares on its existing installs. Until now its reconcile answered 501, so an install provisioned before a version that adds a peer, a schedule or a connection grant never received it, and a peer's calls stayed refused.

  The platform's reconcile and `substrat scope provision` now ask for the ownerless reconcile (`ownerless: 'seat'`). The vertical seats only the tuples its running version declares: schedule grants, peer permissions, and the connection grants the platform delivers. It also re-applies the switches the platform recorded off. It changes nothing else. It writes no owner, leaves roles, entitlements, identity links and sealing keys as they are, and reconciles no entity-grant shapes. It answers `owner: null`. `substrat scope provision` then says the owner was not re-sourced, and that a locked-out owner is not repaired by it. An app that keeps an owner of record but has none for the install still answers 409, and is retried until the record exists. An entitlements delivery does not ask for the ownerless reconcile and is refused as before. `adapter-cloudflare` adds `seatScopeLocal`, which only seats a scope already provisioned for that tenant.

  The console's "Re-run provisioning" says the same when no owner was re-sourced. The "What this app calls" panel now names the second reason a target can grant an app nothing: its install predates the version that declares the app as a peer.

- b854efd: `substrat scope restore` of a `.dump.json` sends the dump's scope stores back, and a full pull keeps a dump's `stores` where the host has them. A masked pull sends an empty store list, because those tables cannot be pseudonymized. A restore body that omits `stores` leaves the live stores untouched.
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
  - @substrat-run/contracts@0.147.0

## 0.1.11

### Patch Changes

- Updated dependencies [381f120]
- Updated dependencies [a55d75e]
- Updated dependencies [56b0af0]
  - @substrat-run/contracts@0.146.0

## 0.1.10

### Patch Changes

- Updated dependencies [e786ff0]
- Updated dependencies [f49cc49]
- Updated dependencies [6aaf822]
- Updated dependencies [2c75a0d]
- Updated dependencies [48e9503]
- Updated dependencies [5554b23]
- Updated dependencies [3782c4c]
- Updated dependencies [fac4f0a]
  - @substrat-run/contracts@0.145.0

## 0.1.9

### Patch Changes

- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
  - @substrat-run/contracts@0.144.0

## 0.1.8

### Patch Changes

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

- Updated dependencies [e55e06c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [dfb653b]
- Updated dependencies [6c44d57]
- Updated dependencies [9454e61]
  - @substrat-run/contracts@0.143.0

## 0.1.7

### Patch Changes

- 6a00cfc: **`ControlPlaneError#problemCode`** reads the taxonomy code the plane's problem document declared (#113), so a caller can branch on what a refusal is instead of on its sentence. It is `undefined` for a body that named no code: an `about:blank` relay, a route the plane does not have, a transport error, or an error raised on the caller's side.

  **`vertical-host`'s `/internal/query`** recognises the read-only console's refusal by its `validation_failed` code instead of the words `read-only console`. The status (400) and the sentence are unchanged.

- Updated dependencies [6a81de3]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0

## 0.1.6

### Patch Changes

- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
  - @substrat-run/contracts@0.141.0

## 0.1.5

### Patch Changes

- Updated dependencies [32df62b]
- Updated dependencies [6154fd9]
- Updated dependencies [6d49012]
- Updated dependencies [55e6241]
- Updated dependencies [13a2067]
- Updated dependencies [72f8e92]
- Updated dependencies [100b47c]
- Updated dependencies [d42bb2b]
- Updated dependencies [e5bd928]
- Updated dependencies [ae80b0d]
- Updated dependencies [a1f40e5]
- Updated dependencies [0e3d406]
- Updated dependencies [fed1f3c]
- Updated dependencies [5405401]
- Updated dependencies [655141a]
- Updated dependencies [f1290ea]
- Updated dependencies [ced5130]
  - @substrat-run/contracts@0.140.0

## 0.1.4

### Patch Changes

- Updated dependencies [2a505df]
- Updated dependencies [ec25a00]
- Updated dependencies [4a14c92]
- Updated dependencies [48bf765]
  - @substrat-run/contracts@0.139.0

## 0.1.3

### Patch Changes

- Updated dependencies [d08b9b1]
- Updated dependencies [f33b1c3]
- Updated dependencies [bc6cc57]
- Updated dependencies [921dfa3]
  - @substrat-run/contracts@0.138.0

## 0.1.2

### Patch Changes

- Updated dependencies [7559e1a]
- Updated dependencies [21055d5]
- Updated dependencies [1c411fc]
- Updated dependencies [fcb587d]
  - @substrat-run/contracts@0.137.0

## 0.1.1

### Patch Changes

- 33b2d44: A refused connect's `ControlPlaneError` now carries the provider `probe` its body named (#605), read off the same parse as the sentence. The field was declared and documented but never filled, so every caller had to re-read the body for it.
- 4eb961d: `npx @substrat-run/cli` installs again. `@substrat-run/control-plane-client@0.1.0` was published with a `workspace:` dependency that npm cannot resolve, so installing the CLI failed with `EUNSUPPORTEDPROTOCOL`. This release republishes the client with a resolvable manifest, and the CLI now requires that version.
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

- Updated dependencies [fb1f624]
- Updated dependencies [4964eb8]
- Updated dependencies [b9b3b82]
- Updated dependencies [3ed9e9d]
- Updated dependencies [cdf32ab]
- Updated dependencies [7a28aea]
- Updated dependencies [7418e7e]
- Updated dependencies [18069f9]
  - @substrat-run/contracts@0.136.0

## 0.1.0

### Minor Changes

- 04f105e: The control-plane client is its own Apache-2.0 package, and the CLI talks to the plane through it (part of #971).

  `@substrat-run/control-plane-client` holds the transport (credential selection, the problem-document reader, `ControlPlaneError`) and `ControlPlaneClient`, reaching nothing but `fetch` and `@substrat-run/contracts`. `@substrat-run/control-plane-api` re-exports it from both entries, so every existing import keeps working; the CLI depends on the client rather than on the AGPL server package. The transport gains an optional `headers` option, `ControlPlaneError` carries the raw `body`, `statusText` and response `headers` of a refusal (and the error `fetch` threw as its `cause`), a raw `request()` hands back the `Response`, and `fetch` is resolved at call time; `ControlPlaneBuilderClient` adds typed methods for the routes the CLI calls. Nothing a deployed caller sends or reads changes, and the CLI prints the same requests and the same messages as before.

### Patch Changes

- Updated dependencies [1dca2da]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/contracts@0.135.0
