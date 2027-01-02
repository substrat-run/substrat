# @substrat-run/cli

## 0.115.1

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

## 0.115.0

### Minor Changes

- e775f4e: An app whose worker entry is written by hand can ship both scope forms with `substrat.handWrittenEntry: { "scopes": "new-supervised" }`. `substrat push` and `substrat serve` refuse it unless the entry and the built worker carry both, and `supervisedScopesFrom(env)` gives a host the second class. An app that does not declare it pushes what it did.

### Patch Changes

- e775f4e: `substrat push` names the app and the setting to ask for when a platform does not open supervised scopes or brokers to it.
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

## 0.114.2

### Patch Changes

- Updated dependencies [4355319]
- Updated dependencies [3913966]
- Updated dependencies [0e8cacf]
- Updated dependencies [768d4c5]
- Updated dependencies [d4ebb3a]
  - @substrat-run/contracts@0.299.0
  - @substrat-run/control-plane-client@0.34.0

## 0.114.1

### Patch Changes

- Updated dependencies [84a5792]
- Updated dependencies [1bfa562]
- Updated dependencies [c4e0120]
- Updated dependencies [1bfa562]
- Updated dependencies [43f73e0]
- Updated dependencies [0387215]
- Updated dependencies [b7b090e]
- Updated dependencies [ba25109]
- Updated dependencies [bb6d267]
- Updated dependencies [029464d]
  - @substrat-run/contracts@0.298.0
  - @substrat-run/control-plane-client@0.33.0

## 0.114.0

### Minor Changes

- d636999: - model-emit: an entry with `scopes: "new-supervised"` and the broker passes `keepObjectBrokers`.
  - cli: `substrat.entry.broker: "supervised"` is accepted beside `scopes: "new-supervised"`, and the CLI refuses a pinned emitter that does not keep the broker objects.
  - adapter-cloudflare: a broker object whose delivery events were ever numbered stays an object after its rows are pruned, so no number is used twice.
- d636999: `substrat entry`, `push` and `serve` warn about a key under `substrat.entry` that nothing reads, naming the nearest one that is read, and about connectors the app defines that its generated entry does not mount. `substrat.entry.connectors` with a `@substrat-run/vertical-host` older than 0.164.0 is refused by that number.
- d636999: `substrat.entry.connectors: true` makes the generated worker entry mount the connectors an app defines itself (the module `substrat.connectors` names) and route the events they declare. Without it the entry is unchanged.
- d636999: Each install can limit how many new people its open sign-up admits a minute (#2773). `substrat.entry.signUp.rateSetting` names a `kind: 'count'` setting the provision module's `envSpec` declares; no value is no limit, `0` and any value that is not a whole number admit nobody, and the dashboard refuses a malformed one when it is saved. The count lives in the identity object's memory, and a newcomer past it is answered as when sign-up is closed. An app that sets `rateSetting` needs this release of `@substrat-run/vertical-auth` too: an identity object from an older one cannot count, so on an install with a limit a newcomer's sign-in fails.

### Patch Changes

- d636999: A promote that cannot move one install, because the app at one end was built before a copy could carry a value the install holds, names it in `installsNotMoved` with the reason and moves the rest.
- d636999: `substrat push` and `push --check` refuse a schedule whose operation does not accept the input the schedule hands it, naming both; such a schedule failed on every run.
- d636999: A masked export keeps ids as they are, the ids inside references included (an app that uses an address as an id shows it in a masked file), says that it is masked, and is refused when restored over a live app; a backup taken of a copy loaded from such a file is refused there too; the restore's admin row says what was loaded and whether it was masked. An install in another deployment of the platform is a live app: a masked file goes into a preview of it.
- d636999: A masked export carries no stored idempotency results or job records, and empties the platform's other free-text cells (errors, a request's result, link labels, file names). Payload fields are masked by name only. The file is for looking, not for putting back.
- d636999: A promote's safety copy says when it cannot tell which views the app has: `leftOut` then ends with "any views the app has". An app on an older build that names its indexes and triggers alone, and does not let the platform read the rest, is the one case.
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
  - @substrat-run/boundary-lint@0.12.0

## 0.113.0

### Minor Changes

- b3ce7d0: A push token can no longer release a private app without the copies of other teams' installs: only a signed-in person acknowledges those (`--no-copy`). A release that changes the database says how many suspended and archived installs it did not copy. Other teams' active installs of a private app are copied before it too, are named in numbers only, and go without a copy only when acknowledged in those counts.
- 0a1a47f: A dump carries the scope's views, filed under the first module table it carries, and says which kinds of object it looked for (`objectKinds`). A load drops every view before the tables and makes the dump's views again after everything else, refusing one that does not read; with `acceptSchemaLoss` it leaves such a view out and its admin row names it. A dump in which any module table does not say it looked for views is refused when the app's migrations its journal names make a view, unless a person passes `acceptSchemaLoss`. A move into a facet carries views, and refuses a view that does not read before it copies. A captured copy refuses a view made or dropped while it reads. The signed door holds a restore's `acceptSchemaLoss` to the signed body. `substrat scope restore` from a `.sqlite` says it looked for views only when the file holds one.
- 8be06d9: `substrat push` warns about an index or a trigger that a migration removes by rebuilding its table and does not make again. The push goes on.
- ef9bc49: Signals for reads are on by default (K-78). The control plane's `VERTICAL_READ_SIGNALS` now selects every app when it is unset, and `off` turns them off for every app at its next upload; `all` and a list of app IDs keep their meaning, and a value it cannot read still selects none. `readSignalsApps` reads it so, and `READ_SIGNALS_OFF` names the stop value. `substrat serve` serves every app with signals on unless started with `SUBSTRAT_READ_SIGNALS=off`. A platform worker's own scopes are still not bound, the node host's `readSignals` stays off by default, and a page still asks on its interval for every read no open socket has confirmed. Takes effect at each app's next upload.
- 0a1a47f: `substrat scope restore --accept-schema-loss <reason>` loads a backup the platform refuses for its indexes, triggers or views, and the admin log records the reason. `RestoreBody` takes `acceptSchemaLoss`.

### Patch Changes

- 0a1a47f: A copy of a scope carries bytes, infinite numbers and integers past 2^53: exports, backups, forks, moves and pulled files write them tagged, and a restore reads them back. An app built with an older kernel refuses such a copy and is named as the reason: push it again. A small integer in a column with no type may come back as a real, as before. A table whose INTEGER PRIMARY KEY is past 2^53 is refused by name. A masked export hands no bytes over. A restore refuses a file holding a value no column can hold, and changes nothing.
- 0a1a47f: A promote's audit row names the safety copies it took, and its answer and `substrat promote` name the indexes and triggers a restore of a backup does not put back. A backup a restore would refuse does not count as a safety copy, and is not kept.
- 2c670a1: `substrat push` always asks for an accepted build and follows it; `SUBSTRAT_ASYNC_BUILD=0` no longer holds the request open, and `--async-build` is accepted and does nothing.
- e24c53f: `substrat environment unset` says what the running app holds afterwards: production's value for a key it carries, nothing, or, when the app did not confirm the removal, the control plane's note on what to do.
- Updated dependencies [0a1a47f]
- Updated dependencies [b3ce7d0]
- Updated dependencies [0a1a47f]
- Updated dependencies [b3ce7d0]
- Updated dependencies [0a1a47f]
- Updated dependencies [a0ed486]
- Updated dependencies [8be06d9]
- Updated dependencies [0a1a47f]
  - @substrat-run/contracts@0.296.0
  - @substrat-run/control-plane-client@0.32.0

## 0.112.4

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

## 0.112.3

### Patch Changes

- Updated dependencies [8402f91]
- Updated dependencies [255c2cf]
- Updated dependencies [a28b7fd]
- Updated dependencies [b1501d1]
- Updated dependencies [b215de7]
- Updated dependencies [79ed376]
- Updated dependencies [c7bcf32]
- Updated dependencies [29dd4a2]
- Updated dependencies [33199d9]
- Updated dependencies [60eaa24]
  - @substrat-run/contracts@0.294.0
  - @substrat-run/model-view@0.20.0

## 0.112.2

### Patch Changes

- bed6fcd: A connection whose provider holds no scope bindings (mail, e-signing) reads its bindings as an empty list instead of a 501, and a binding write to one is refused as a `conflict` with reason `no_scope_bindings` (`NO_SCOPE_BINDINGS_REASON`). `substrat connection bind` and `bindings` say so in words.
- Updated dependencies [bed6fcd]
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
  - @substrat-run/control-plane-client@0.31.0
  - @substrat-run/contracts@0.293.0

## 0.112.1

### Patch Changes

- Updated dependencies [761b652]
- Updated dependencies [97be55e]
- Updated dependencies [3c69403]
- Updated dependencies [a3cf95f]
- Updated dependencies [e7fb2d3]
- Updated dependencies [e0e7f2a]
  - @substrat-run/contracts@0.292.0

## 0.112.0

### Minor Changes

- 8c0ced8: `substrat environment rm --delete-data` lists what it will delete and asks for the environment's name; `--yes` skips the question for scripts.

### Patch Changes

- Updated dependencies [da86dc0]
  - @substrat-run/contracts@0.291.0

## 0.111.0

### Minor Changes

- 534597b: A platform-owned app's installs are copied before a release that changes their database, in every team, up to 20 a promote and inside one request's budget of time and pages (K-79, amended). Copies that run out of it part way are counted with the installs that get none. Past that, and for a listed app's installs or an earlier major's, which get no copy, such a release is refused (`pre_promote_no_copy`, counts only) until a person acknowledges how many installs in how many teams go without one: `acknowledge.noCopy`, `substrat promote --no-copy <installs>:<teams>`. It needs a current review, is taken only from a person's sign-in, asks again when a count grows, and the answer (`noCopyTaken`) and the audit row record it.
- 22e6418: A version records which platform packages it was built with (`kernel`, `adapter-cloudflare`, `vertical-host`, `contracts`), as resolved at push and beside the version's origin. `substrat push` sends the installed versions, the platform's own build sends what it resolved in its workspace, and the control plane reads the list as data: names from a fixed list, a version's shape, anything else read as absent. A version that recorded none reads `unknown`. Older clients keep working.

### Patch Changes

- Updated dependencies [2d63b53]
- Updated dependencies [534597b]
- Updated dependencies [22e6418]
- Updated dependencies [947427e]
- Updated dependencies [22eb489]
  - @substrat-run/contracts@0.290.0
  - @substrat-run/control-plane-client@0.30.0

## 0.110.0

### Minor Changes

- c520326: A promote that would take no safety copy of an install, because the install's script serves a copy carried away, is refused with nothing changed until a person names those installs (K-79, amended). The refusal (`pre_promote_copy_skipped`) lists every such install and why; `acknowledge.copySkipped` (`substrat promote --copy-skipped <id,…>`) names them, needs a current review, is taken only from a person's sign-in, and is recorded with the promote's acknowledgements. An install it does not name refuses again, and `withoutCopy` does not stand in for it.

### Patch Changes

- c8e76dd: The control plane says which of the platform's switches are on (`SCOPE_FACETS`, `ROUTES_FACETS`, `PLATFORM_HOST`) with every request to the build service, and a build service whose own part company refuses the build of an app that declares what the differing switch decides (supervised scopes, the routes facet or the platform's host), and no other build, with the operator's instruction in the log and a sentence that tells the author it is the platform's setting. Before, it refused such an app in words that told its author to remove a declaration. The entry's refusal now says that a build service not set for it is the platform's setting. A control plane or build service from before changes nothing.
- Updated dependencies [c8e76dd]
- Updated dependencies [f10ebe8]
- Updated dependencies [6fe27cc]
- Updated dependencies [efec327]
- Updated dependencies [c520326]
  - @substrat-run/contracts@0.289.0
  - @substrat-run/model-view@0.19.0
  - @substrat-run/control-plane-client@0.29.0

## 0.109.0

### Minor Changes

- 0ff83ca: `substrat preview create --empty --seed` asks for the version's own sample world in a clean room and says who can sign in and where; it is refused without `--empty` and together with `--keep-world` or `--source-scope`.

### Patch Changes

- dd154bd: Where the platform host is packaged, a release whose `@substrat-run/platform-host` is a newer minor or major than the app's own `@substrat-run/adapter-cloudflare` is refused, and the message gives one command, for the app's package manager, that raises every package of the fixed group the app declares to the host's version. A newer patch alone passes. The check runs when the host is packaged, which for an app the platform builds is its build after the upload; it does not run before the upload.
- f934e95: An app whose routes run in their facet is refused at build when its routes call the platform's relay, naming the helper and what to use, instead of failing at the first request. The helpers (`listBindings`, `mailInAddress`, `listConnectLinks` and the rest) now say what is missing when they have no platform address.
- 93ffb1b: A route that runs in its facet can read from the platform: `door.platform` makes `listBindings`, `listOwnConnections`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress` through the door handle, for the handle's tenant and the routed scope, with no credential. An older host answers that the call is not available. The refusal at build now points at `door.platform`.

  A checkout's return urls are at most 5000 characters, as Stripe's Checkout Session holds them, and a unit amount at most 32, so no free string in the handle's call schemas is unbounded.

## 0.108.1

### Patch Changes

- 7f3eedc: A promote that did not move an install onto the new version, because the install's script serves a copy marked as carried away, now finishes and says so: `PromoteResult` carries `installsNotMoved`, and `substrat promote` prints one line per such install. The version is live and the other installs moved.
- 6ab4155: A promote refused after the serve (an export break holding one install back) now also prints the installs it left behind for a marked copy, in the words a live promote uses, and `substrat push --json` names them under `installsNotMoved`.
- Updated dependencies [4cc6657]
- Updated dependencies [9b3aad2]
- Updated dependencies [2d0d332]
  - @substrat-run/contracts@0.288.0

## 0.108.0

### Minor Changes

- 1b9a460: `--cp=<url>` and `--tenant=<id>` are read like `--cp <url>` and `--tenant <id>`: the `=` spelling used to be ignored, so a command answered from the saved current environment instead of the one named. Behaviour that can break a script: `--cp`, `--tenant` or `--token` with no value is now refused (it used to fall back to the saved environment), and a command is refused, before it does anything, when it is given an option it does not take (`substrat model --cp …`, a misspelt `--tennant`, `--cp` on a command that never talks to a control plane). Every option a command reads today is still accepted, held by a test that scans the source. Commands that change something now print which control plane they act on before they act.
- 2aedd53: An app on the generated entry can be the master of an MCP chain (#4532): `substrat.entry.mcpApps` names a module exporting `mcpAppRoutes(c)`, and the entry hands `/api/mcp` the person's other apps through `workerDoor`'s new `door.mcpApps(routes)`, which exchanges the person's own bearer at this MCP endpoint, from whichever MCP client holds it (vertical-auth's new `presentedMcpBearer`), at the install's issuer for a token for each app. An entry that declares no `mcpApps` is unchanged.

### Patch Changes

- b28e304: Readers of a problem document take its sentence from `detail`, not from the deprecated `error` duplicate beside it: the app-client's batch refusal, the CLI's hostname and restore refusals, the builder studio's calls, a peer call's refusal (vertical-host's peer client, the router, the local peer router), the platform email relay's, a vertical's refusal read by the control plane, the CLI's preview poll, and the generated browser client (which reads `detail` first, then an app's own `{ error }`). The field is still written; part 2 removes it.

  A refused restore now answers one sentence, headline and cause, in `detail`.

  The CLI's hostname and restore refusals, and the email relay's, still fall back to `error` for a control plane that answers it alone (an older one); a restore refusal prints the headline from `error` and the cause from `detail` when they differ, as the control plane's 422 for an unloadable dump sends them.

- b2e82a1: A promote that took no safety copy of an install, because the install's script serves a copy marked as carried away, now says so: `PromoteResult` carries `safetyCopiesSkipped`, and `substrat promote` prints one line per such install, saying it was not copied, why, and that the migration runs on it without a copy.
- Updated dependencies [0d97032]
  - @substrat-run/contracts@0.287.0

## 0.107.2

### Patch Changes

- Updated dependencies [2bf8145]
  - @substrat-run/contracts@0.286.0

## 0.107.1

### Patch Changes

- Updated dependencies [127da4e]
  - @substrat-run/contracts@0.285.0

## 0.107.0

### Minor Changes

- 79a0e80: A peer call can name the contract it uses and one of its members instead of the app (`door.peerAs(c, { contract }, member, input)`): the directory resolves it through the install's binding for that contract and maps the member to the operation the bound install offers it through. The local broker, `devDelegate` and `substrat serve --peer` resolve it the same way. An entry may keep refresh tokens when its model uses a contract, with no app in `substrat.dependencies`.

### Patch Changes

- Updated dependencies [79a0e80]
- Updated dependencies [24578bc]
- Updated dependencies [666646d]
- Updated dependencies [3ecd905]
- Updated dependencies [b3bb51f]
  - @substrat-run/contracts@0.284.0

## 0.106.3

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
  - @substrat-run/control-plane-client@0.28.0

## 0.106.2

### Patch Changes

- 13bfc7b: The entry's refusals name `substrat.dependencies`, the spelling that replaces `substrat.calls` and `substrat.people`; nothing new is refused.
- ac5928e: Source uploads (#4315), behind the switch that is off: redemption refuses a later step proved by anyone but the person who started the upload (an abort excepted), and `mintUpload` refuses a name whose renamed form would pass 255 bytes under the `rename` rule, before any session exists. `substrat push` refuses a `sourceReads` or `sourceWrites` entry naming a key no module declares, or a provider declared twice.
- Updated dependencies [ed1a82f]
- Updated dependencies [4523e1f]
- Updated dependencies [e8a1f15]
- Updated dependencies [a5ad15a]
- Updated dependencies [035cd88]
- Updated dependencies [4454e00]
- Updated dependencies [ac5928e]
- Updated dependencies [01e4e7e]
  - @substrat-run/contracts@0.282.0
  - @substrat-run/control-plane-client@0.27.0
  - @substrat-run/model-view@0.18.0

## 0.106.1

### Patch Changes

- Updated dependencies [6eb82da]
- Updated dependencies [d837ebc]
- Updated dependencies [103d2e7]
  - @substrat-run/contracts@0.281.0

## 0.106.0

### Minor Changes

- 1fe352f: A platform build can build a release whose routes run in their facet, or that runs on the platform's own host, but only when it is told the plane ships each one. `entryVerdict` has its own `platformHost` option, so a build told only about the routes facet still refuses a release on the host. In the builder, `ROUTES_FACETS` and `PLATFORM_HOST` are set beside `SCOPE_FACETS`, and in no environment (RFC §6.4).

### Patch Changes

- e3d0875: `substrat push --check` now refuses a source with no pnpm lockfile, as a push does. An app inside a pnpm workspace that does not list it is refused only when its `dependencies` name something the root `package.json` lacks and no hoisting setting is in play; anything else the check cannot prove is a note naming the names. A missing `pnpm` is reported as such.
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
  - @substrat-run/control-plane-client@0.26.0

## 0.105.0

### Minor Changes

- 924d807: #4395: an app that declares `substrat.client` serves the client its release holds at `GET /api/client.ts`, behind the sign-in `openapi.json` is behind, with an `ETag`. `docs.client` in `mountOperations`, `client` in `renderEntry`, and `substrat client --from <url> --out <file> [--check]` writes it without the app's source, reading the token from `SUBSTRAT_APP_TOKEN`.
- fe5e8cf: `substrat hostnames bind --canonical` makes the bound domain the surface's primary address (a later platform-minted hostname is still derived from the platform's base, not the custom domain), `substrat installs --active` lists only the installs serving now, and `substrat push` says when the project's own boundary-lint is older than the one the push judges with.
- defc3e5: An app's declared issuer scopes (`substrat.issuerScopes`) are now part of its permission surface. `substrat push` carries them in the registry the permission digest covers, and the control plane refuses a push whose declaration and registry copy disagree, so a version that adds or drops a scope cannot be promoted without the permission acknowledgement. The promote diff names each scope gained or lost, in `substrat promote`, the dashboard's promote dialog, Permissions tab and release ledger, and the console. A promote or rollback that moves the scopes settles the machine client of every install it moved in the same request, so a narrowing is taken from the client at once; the answer reports it as `machineClients`. An app that declares issuer scopes needs this CLI to push.
- d55c4be: Add `substrat repo access <slug>`, a ten-minute read credential for an app's own repository (printed only with `--json`), and `substrat git-credential`, a git credential helper that hands git a fresh read token for a hosted project's repository on every request and keeps none on disk. `substrat repo setup-git <slug>` makes it git's only helper for that host, and `--undo` removes it.
- 58ae1d0: Staff can read who holds which role in an app's scope and take back one named seat (#3721): `substrat scope seats <scopeId>` lists each seat with the holder its role records (`unrecorded` for a role stored before holders were recorded), and `substrat scope unseat <scopeId> --principal <id> --role <key>` prints the role's seats and takes back the one named, in the app's own deployment. It never takes the owner of record's seat in the owner's role, nor their last seat; a seat in a role stored `holder: 'system'` is taken only with `--system-held`; each take-back is audited as a member change (`take-back`). New staff-only routes: `GET /tenants/:tenantId/scopes/:scopeId/role-seats` and `POST …/role-seats/take-back`; on the app, `/internal/role-seats` and `/internal/role-seats/take-back` (an app pushed before them answers that it must be pushed again). The refusal of a system-held role whose seat predates recorded holders now names the two commands.

### Patch Changes

- Updated dependencies [a62439e]
- Updated dependencies [75a34a0]
- Updated dependencies [defc3e5]
- Updated dependencies [fd57ead]
- Updated dependencies [58ae1d0]
- Updated dependencies [cf532aa]
  - @substrat-run/contracts@0.279.0
  - @substrat-run/control-plane-client@0.25.0

## 0.104.0

### Minor Changes

- 8e80dec: `substrat push` and `push --check` warn about a lockfile below the app's root (an `app/package-lock.json` makes `app/` a project the root `pnpm install` never installs); a later version refuses it, and the hint for an undeclared UI now shows `"build": "vite build app"` instead of an `npm --prefix app` build.
- 1890afb: `substrat.entry.platformHost`: `substrat push` ships the platform's own host the app pins as its main module, with the app's declarations as data and no script of its own, to a plane that lists `platform-host`; the uploader takes it behind its own switch, off by default (RFC §6.4).
- 692ecdb: Staff can mark a team not billable (D-88, amended 2026-12-24). The platform-granted `not-billable` entitlement carries no plan and an optional end; the reason is kept only on the admin-log row, through the new audit-only `note` on `grantEntitlement`, which no grant stores and `GET /admin-log` shows only to staff. Ending a mark is a row of its own, so who ended it is recorded beside who set it. The staff routes `/tenants/:tenantId/billing/not-billable` set and end it, and so does `substrat billing not-billable`. Every place that judges a payer asks `readPayerStanding`; a mark is not a card for the second-team limit. The console shows the mark on the tenant page, the tenant list and Meters, and the dashboard's Billing tab says the team is not billed. The mark counts in no licensing meter (`foldMeterReading`). A card granted or a mark set releases the hold and pause of every tenant the payer pays for, even when the payer's own row already reads clear.

### Patch Changes

- f52b6a2: The warning on `substrat.calls` and `substrat.people` words its replacement as the control plane does: a people master no call names gets no suggested entry, since an entry would also call it, and the warning says so.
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
  - @substrat-run/control-plane-client@0.24.0

## 0.103.0

### Minor Changes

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
- f51e41b: `substrat preview create --keep-world` keeps a seeded preview's world as it stands when its build never recorded its end, and builds nothing. keepWorld keeps only what a build left: with no build left open the push is refused and nothing is seated, built or changed (a preview never seeded is not seeded by it), a fresh preview is built as any is, and a build left open with nobody seated is built under a key of its own. A deployment from before keepWorld, read only by its unknown-field refusal, is answered with the vertical-host release that takes it.
- 590b84a: An app on the generated entry can be the target of an MCP chain (#4532): when its modules delegate to another app on the `mcp` channel, `workerDoor`'s new `mcpDelegations` option takes that app's call to `/api/mcp` for a person, only on the MCP endpoint, only as a person the app already knows, and capped to the declared keys. An entry that declares no such delegation is unchanged.
- 91c16d6: A promote onto a release that takes its people from another app settles each install it moved as the install step would (the tenant's one live install of the master, or a held binding recorded as the master's). It writes only where `PEOPLE_BINDING_BACKFILL=on`; elsewhere it writes nothing and answers what it would bind (`peopleBindings.dryRun`, `wouldBind`). Either way the answer, printed by `substrat promote`, lists the installs whose tenant must still choose. The owner seat says when an install owes that choice (`peopleChoice`), and the dashboard's app page shows it.
- 693fb21: `substrat serve --record-peers` writes each peer call a served app answered to `.data/peer-recordings/<caller>/<target>.json`, the file `substrat environment record` scrubs and gives a named environment with no pair.

### Patch Changes

- 823d9c7: A push never reaps or empties a named environment: `--refresh` on one is refused, and so is a push while an operator has it suspended or archived. Its data goes only with `substrat environment rm <name> --delete-data`. A tag named an environment while a push runs is judged again in the push's own writes: its reap claim and an expiry on an environment's preview are refused in the directory write, and naming a preview a push has claimed is refused.
- fe6bf0c: A promote's people-master step that a failure stops partway still answers the bindings it wrote before it, the install it failed on and the installs it did not try (`peopleBindings.notTried`), and `substrat promote` prints all three.
- Updated dependencies [db39f7e]
- Updated dependencies [52b7dda]
- Updated dependencies [b177de0]
- Updated dependencies [f51e41b]
- Updated dependencies [e5d8d49]
- Updated dependencies [91c16d6]
- Updated dependencies [fe6bf0c]
- Updated dependencies [7f75584]
- Updated dependencies [33f1325]
- Updated dependencies [860a552]
- Updated dependencies [56792c3]
- Updated dependencies [9605f74]
- Updated dependencies [4115155]
  - @substrat-run/contracts@0.277.0
  - @substrat-run/control-plane-client@0.23.0

## 0.102.3

### Patch Changes

- ca16caf: `substrat push` holds the 48 MiB source limit to what it sends: files the platform's builder already holds no longer count, so an app in the platform's own workspace is not refused as the platform's packages grow.
- 30c1683: `substrat serve` no longer keeps a browser on the previous build of a rebuilt file: static assets are answered with no `ETag` and `Cache-Control: no-store` (#4636).
- Updated dependencies [a67af49]
- Updated dependencies [27e0ee9]
  - @substrat-run/contracts@0.276.0

## 0.102.2

### Patch Changes

- f20b754: An app whose sign-in is not configured no longer tells a visitor which setting is missing or which issuer was refused (#3462): it answers one neutral sentence (`SIGN_IN_UNAVAILABLE_DETAIL`, new in contracts) and logs the reason. `substrat serve` recognises the new answer.
- Updated dependencies [6d3c8bb]
- Updated dependencies [3e1fdd1]
- Updated dependencies [c8375c3]
- Updated dependencies [f20b754]
- Updated dependencies [bc1c317]
  - @substrat-run/contracts@0.275.0

## 0.102.1

### Patch Changes

- 6e8969b: Routine dependency updates (`@babel/parser`, `@awesome.me/webawesome` 3.16, `ai` 7.1.15).
- b7d662f: The data-loss check before a push no longer stops at the first migration it cannot run on made-up rows. A JSON list column moved into rows with `json_each` is now checked; any other such migration is skipped and named, the ones after it are still checked, and the result stays INCOMPLETE.

## 0.102.0

### Minor Changes

- 9c5d997: A promote review asks for exactly what the promote refuses, and names each Durable Object class added or removed.

### Patch Changes

- Updated dependencies [9c5d997]
  - @substrat-run/contracts@0.274.0
  - @substrat-run/control-plane-client@0.22.0

## 0.101.0

### Minor Changes

- 9d49607: `substrat push` now minifies the worker bundle it builds, so the app holds less JavaScript heap once it is loaded (one deployed worker saved about 7 MB) and sits further from Cloudflare's startup limit (error 10021). The startup-memory warning measures the minified bundle. Function and class names are kept, so stack traces still read. A hand-authored `wrangler.jsonc` that sets `minify: false` is honoured.

### Patch Changes

- Updated dependencies [c6125f0]
  - @substrat-run/contracts@0.273.0

## 0.100.4

### Patch Changes

- Updated dependencies [c580b71]
  - @substrat-run/contracts@0.272.0

## 0.100.3

### Patch Changes

- Updated dependencies [ca03b79]
  - @substrat-run/contracts@0.271.0

## 0.100.2

### Patch Changes

- Updated dependencies [63567b2]
- Updated dependencies [1c1f8b2]
  - @substrat-run/contracts@0.270.0

## 0.100.1

### Patch Changes

- 21cfaf3: The Meridian demo vertical is removed. `substrat push`'s `runtimeNeeds` hint now names ticket0's
  generated entry as the reference, and the docs no longer describe Meridian as a demo.
- Updated dependencies [4e16fa6]
- Updated dependencies [98bd6ec]
- Updated dependencies [3000ec6]
  - @substrat-run/contracts@0.269.0

## 0.100.0

### Minor Changes

- 1967b93: An entry in `substrat.dependencies` may name the contracts the app uses with that app, for example `{ "app": "todo", "uses": ["@todo/lists@1"] }`. A push is refused when the app's model does not use a contract it names. Naming one gives no access.
- 10a7313: An install whose use of a contract acts as the person holds the offer's keys only for a person, never as itself (D-89 part C). Its contract binding names the contracts its running version uses so (`person`). The offering install marks each one beside its bound marker (`bound-person:`) and seats none of their keys for the app. Neither scope host's door admits the app to those operations on its own call or a delivery, and the checker and the peer status read do not count the keys as the app's. A person's call through the install still reaches them. An app that takes its people from another app may now offer contracts too: its door takes its master's call through an offer, with the keys passed on as `bound`, and `devPeople` does the same locally.
- 14fcab4: An install whose use of a contract acts as the person may read for that person with the keys the contract's offer opens. `offerDelegations` and `personUsesOf` derive both halves, the generated entry hands the door every module's `offers`, and the version flow serves them to the dashboard, which grants the team auth-server's exchange only to such a bound install (D-89). Such a call writes only when one owner holds both apps (D-96). A push is refused when the offers naming one contract open more keys together than a delegation can carry.
- 62b9d50: `substrat serve` binds a use a dependency entry names to that app alone, as a hosted install does, and says so when that app is not served; contracts exports `usedWithOf`.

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

## 0.99.0

### Minor Changes

- fd2bd5f: An app's worker can read an address a person supplies with `publicReadLine`: https on every redirect, without credentials, capped and budgeted, with its `Content-Length` kept. The platform can enable public reads for named apps. A read that fails or is abandoned gives its budget back, and no error repeats the address.
- 3426f20: `substrat scope status` and the console's scope page say how many of the running version's migrations a scope has recorded, and which are missing, or why that is unknown. The platform sweep no longer reports migration figures from a control plane that runs no modules, where every scope read as migrated.
- 2b77211: A connector field may declare `reaches`: the address of the customer's own server. A push checks it and a promote asks about it; no call reaches the address yet.

### Patch Changes

- d2f45f6: Migration state that nothing records is no longer reported as success. `GET /fleet/migrations` answers `501` on a control plane that runs no app modules, so `StaffClient.migrationProgress()` now throws a `501` against the hosted control plane. `substrat scope status` says a hosted app's schema is unknown, and the console drops its Migrations tab and the `Schema 0` row.
- 5234ee7: The control plane computes a version's permission digest from the registry it carries, and stores that one.
- 1cd2aa7: A push warns when the app's code holds more than 60 MB of JavaScript heap once it is loaded, since Cloudflare may then refuse it for taking too long to start (error 10021). The platform measures it during the build, after garbage collection, so memory let go of while loading and `ArrayBuffer` bytes are not counted. The version is published all the same.
- Updated dependencies [fd2bd5f]
- Updated dependencies [35ec5b7]
- Updated dependencies [0f90784]
- Updated dependencies [51beb9f]
- Updated dependencies [d2f45f6]
- Updated dependencies [5234ee7]
- Updated dependencies [3426f20]
- Updated dependencies [1cd2aa7]
- Updated dependencies [2b77211]
- Updated dependencies [d00921f]
- Updated dependencies [543d2f2]
  - @substrat-run/contracts@0.267.0
  - @substrat-run/control-plane-client@0.21.0

## 0.98.1

### Patch Changes

- Updated dependencies [9d2744b]
- Updated dependencies [30a9eb0]
  - @substrat-run/contracts@0.266.0

## 0.98.0

### Minor Changes

- 8a22d8a: A contract binding names the contracts its caller's running version uses with personal data, and the offering install marks each one beside its bound marker (D-89, row 14 step 3-3).
- 4e9ab92: An app's declarations, for an entry whose scopes and routes all run as facets (Track B, scope-facets.md §9): kernel's `appDeclarationsOf` states a provision module's modules, roles, grants, settings and service roles as data, `declaredApp` reads them back, and a module's declaration now carries the event payloads it states; `renderEntry` writes them into a `scopes: "supervised"` entry with `routesFacet`, which imports no provision module, and `substrat entry` makes them with the kernel the app pins.
- 3792ee8: A delegation may name a contract the app offers instead of an app (`{ contract, permissions, channels: ['peer'] }`, D-89): whichever install a tenant binds to the app for that contract may act for a person there with those keys, and no other. The door hands the keys on as `bound`, and both scope hosts count them only once they find the calling install bound for the contract (`delegationThroughBindings`); the dashboard delivers the grant to each bound install (`GET /tenants/:t/scopes/:s/contract-bindings-to`), and `PERMISSIONS.md` names the row by its contract.
- edca19a: Push sends each module's offers, and both control-plane push routes refuse a registry whose offers differ from what the modules declare.

### Patch Changes

- d5b3442: Authorize direct peer writes for a person under D-96 using the plugin's people binding in the K-72 read model. Person calls read only KV and a separate 10-second isolate cache. A rebind takes effect after KV propagation and at most another 10 seconds of isolate caching. The publisher seeds routes for peer delegations and marked people bindings. A missing KV route answers unavailable for 10 seconds per isolate and peer key, with one background publication request per window. The router carries the write facts in the signed peer invocation body, including in signed-only mode. The local serve broker marks calls from the served people master.

  Deploy the publisher and complete the K-63 people-binding backfill before deploying the router's KV-only person path. Verify that the routes and write facts are published before rebuilding a dependent that relies on them. Run `POST /people-bindings/backfill` as a dry run first, then apply it with `dryRun: false` while `PEOPLE_BINDING_BACKFILL=on`. Follow `nextCursor` for each pass and have tenants choose a master for any undecided installs that need direct writes.

- d5d73ac: An entitlement grant or revoke now reaches a tenant's existing installs: a revoked key was honoured until something else reconciled them (#4795).

  `provisionReconcileTarget` and `reconcileProgressOf` take the tenant's list, and `HostAdmin` gains `fleetEntitlements`.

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
  - @substrat-run/model-view@0.17.0

## 0.97.0

### Minor Changes

- fd59c8d: An upload carries a supervised delivery broker's facet, behind the switch that ships a scope's facet: `substrat push` packages it once the control plane lists `broker-facet`, the push route binds it beside a supervised scope's facet, the platform's broker forwards to the supervisor the generated entry registers, and the broker's relay goes through its supervisor's handle, pinned to its tenant.
- ffc1fae: An app beside supervised scopes may run its own routes in their facet with `substrat.entry.routesFacet: true`, off by default: the generated entry imports no routes module, serves its door to the routes through handles pinned to the tenant, and runs the door module's hooks in the facet (`renderRoutesFacet`, `bridgedDoorOptions`, `localRoutesFacet`). `substrat push` packs the routes facet only for a platform that says it ships one, `--check` refuses it, and `substrat serve` binds it.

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
  - @substrat-run/model-view@0.16.0

## 0.96.0

### Minor Changes

- 9162c12: Add JSON for identity, saved logins, installs, hostname lists and DNS actions, and entitlement lists. Distinguish missing and expired sessions by exit code.
- 39fbd5d: `substrat install <slug>` installs an app the workspace owns at its prod version, and `substrat update <slug|scopeId>` moves an install to the current prod version, with no visit to the dashboard. Both require the signed-in person to have permission to manage apps in the selected workspace. A resumed binding reports an unknown owner-seat reservation. An install that needs a choice the workspace leaves open is refused, naming the flag that makes it; an update that would break another install's imports is refused with the listing, unless `--ack-export-break`. Running `substrat install` again finishes an install an earlier attempt left part way. Installs made this way appear in the dashboard's Apps list once they finish. The kernel exports the home-scope rule over scope rows already read (`homeScopeAmong`, `isHomeScopeCandidate`).
- 175d316: An app offers or uses the platform's issuer contract, `@substrat/oidc-issuer@1`, in package.json as `substrat.offers` / `substrat.uses` (D-89). `substrat push` folds it into `provides` / `requires: ["oidc-issuer"]`, so nothing the platform runs changes, and warns when `oidc-issuer` is still written in `provides` or `requires`. A connector in `requires` stays there.
- 5b7bbae: Report live, waiting and failed outcomes with the published version and promotion review from `push --json`.
- 0e9a03c: Warn before upload and during `push --check` when a module requires an entitlement outside the app's namespace.
- 477bc89: A use of a contract says whom it acts as and whether a person's data reaches the app (`as: 'person'`, `personalData: true`), and PERMISSIONS.md shows every use that way (D-89).

### Patch Changes

- 99d1d55: A promote refused because its safety copy failed asks, in the promote dialog, whether to release it without a copy (K-79).
- c978bdd: A promote whose answer is lost reports the current channel and any different serving version while leaving the request outcome unknown, and a promote may use more CPU time to copy a large app.
- Updated dependencies [39fbd5d]
- Updated dependencies [99d1d55]
- Updated dependencies [06c68d8]
- Updated dependencies [175d316]
- Updated dependencies [9cff2d3]
- Updated dependencies [c978bdd]
- Updated dependencies [e36b63b]
- Updated dependencies [477bc89]
  - @substrat-run/control-plane-client@0.20.0
  - @substrat-run/contracts@0.263.0
  - @substrat-run/model-view@0.15.0

## 0.95.0

### Minor Changes

- 982b7b0: Add `substrat clone` for hosted app source. People who can manage apps can clone the project branch, and the workspace audit records each issued read.
- 2bc6243: `substrat whoami` prints each workspace's dashboard address, read from the dashboard's new team `about` route, since the dashboard addresses a team by a slug of its own. The dashboard's install page takes `?app=<slug>` and opens on that app's Configure step.
- d3387b4: List latest and served app versions across readable workspaces with `substrat dashboard deployments --all-workspaces`.

### Patch Changes

- Updated dependencies [982b7b0]
- Updated dependencies [59d7da9]
- Updated dependencies [e093f4c]
  - @substrat-run/contracts@0.262.0

## 0.94.1

### Patch Changes

- Updated dependencies [fca8335]
  - @substrat-run/contracts@0.261.0

## 0.94.0

### Minor Changes

- c721713: List the newest and channel versions per app with a total and the latest Git repository. Use `substrat dashboard deployments --versions all` for full history or pass a recent version count.

### Patch Changes

- Updated dependencies [edaa457]
- Updated dependencies [864118e]
- Updated dependencies [8597299]
- Updated dependencies [ba7cf2d]
  - @substrat-run/contracts@0.260.0

## 0.93.0

### Minor Changes

- 0c2a41d: `substrat serve` marks peer calls as the platform's router does: `--peer-query-only` (or `PEER_CALLS_QUERY_ONLY=on`) holds a call made as the calling app to declared queries (D-90), and an app serving a call made for a person asks the calling app about that person as a person question (D-96).

### Patch Changes

- Updated dependencies [a60d8bf]
- Updated dependencies [6ef7c6c]
- Updated dependencies [2969d4f]
- Updated dependencies [e43f657]
  - @substrat-run/contracts@0.259.0

## 0.92.0

### Minor Changes

- 1d8617a: `substrat serve` fulfils `provision-child`: the child scope is provisioned under the dev node, kept across restarts and drained; the rules it shares with the control plane's drain move to `@substrat-run/contracts`.

  A child's id is reserved for its parent and slug before the entry is asked, the child types the home type declares are judged before anything is written (`childTypeRefusal`, shared with the kernel), and a child is recorded before its request settles `done`.

- 142f702: Open sign-up can be narrowed to whom an app's own operation admits (`substrat.entry.signUp.admits`, #4578): the door runs it as the newcomer before the record, and a refusal admits nobody. The CLI refuses a model-emit that would drop it.

### Patch Changes

- 971fe3e: `substrat serve` says plainly when the entry answers un-routed requests from a different node than `DEV_NODE_*`, instead of every request answering 503 after a configure that said 200.
- Updated dependencies [1d8617a]
  - @substrat-run/contracts@0.258.0

## 0.91.0

### Minor Changes

- 7b1da1e: The platform's build re-emits a declared browser client from the release's source and refuses the release when it differs or is missing (D-95).
- b6ef1ab: app-client: a page opens the signal socket when its scope offers one, asks again for a read its scope says changed, and leaves a read the scope watches fully off the interval. cli: `substrat serve` passes a WebSocket upgrade through to the vertical, and `SUBSTRAT_READ_SIGNALS=on` turns the signals on locally.
- 68e95a6: The permission registry carries the contracts an app offers, so an offer gaining an operation or a key moves the permission digest and a promote asks before an app bound for the contract may do more. The promote diff, in the dashboard, the console and `substrat promote`, names each change.
- 5fd620e: `substrat push` warns when package.json still writes `substrat.calls` or `substrat.people`, which the one dependency replaces (D-89), and prints the `substrat.dependencies` that replaces them. Both keep working.

### Patch Changes

- f700a10: R14: an app's pages call its own API through the generated client. A hand-written `fetch`, `WebSocket` or `EventSource` to `/api…` is refused in an app that declares `substrat.client` and a warning elsewhere; a reasoned `boundary-lint-allow R14` block opts a call out (D-95). `substrat push` reports the warning and pushes.
- Updated dependencies [f700a10]
- Updated dependencies [6589d68]
- Updated dependencies [29a41f3]
- Updated dependencies [60d1432]
- Updated dependencies [68e95a6]
- Updated dependencies [31df219]
- Updated dependencies [49ab03a]
  - @substrat-run/boundary-lint@0.11.0
  - @substrat-run/contracts@0.257.0

## 0.90.1

### Patch Changes

- Updated dependencies [dc3b321]
- Updated dependencies [8be7d9e]
- Updated dependencies [244f40a]
- Updated dependencies [244f40a]
- Updated dependencies [028d439]
  - @substrat-run/contracts@0.256.0
  - @substrat-run/control-plane-client@0.19.0

## 0.90.0

### Minor Changes

- 38662bd: A promote that changes the database of a private app copies every install before the new code is served, and is refused with nothing changed when a copy fails. `substrat promote … --without-copy` (`acknowledge.withoutCopy`) releases it without one, and is recorded. The copy is a backup the platform deletes after 30 days; `promoteVersion` takes `judgeOnly` (K-79).
- b2e6275: A named environment holds a scrubbed recording of a connector's calls, one per provider (D-93): `substrat environment connector-recording <name> <provider> <file>`, `HostAdmin.setEnvironmentConnectorRecording`, `PUT`/`DELETE /verticals/:slug/environments/:name/connector-recordings/:provider`. Production holds none. What answers from one is a separate choice.
- b2e6275: A named environment's connector calls can be answered from its recordings instead of the provider (D-93): `substrat environment effects <name> recorded-connections`. Nothing is sent, and a request with no recorded answer is refused. Off until the control plane switches it on.
- 975c855: An app that owns its people can take a call another app makes for one of them (D-96). `workerDoor` takes `delegations`, and `substrat entry` writes it for an app whose modules delegate to another app on the `peer` channel; that app must be in `substrat.calls` and admitted in `peers`. The person is who the receiving app's own directory knows, and the call can only read: `getScope`'s `delegation.readOnly` makes both hosts refuse and roll back an operation that changed a row.
- 2224604: D-96: a peer call may name the scope it means (`scopeId` on `peerClient(...).invoke` and `door.peerAs`): an install of the target app in the caller's tenant, or a child scope under one. It reaches that scope or is refused with `not_found`, never another one. A caller bound to one install may name that install and the scopes under it.

### Patch Changes

- 22a9c68: A contract may offer an entity other apps keep copies of: the list a copy starts from and the events that carry it on. An install whose use does not say that it handles a merge and an erasure is refused (K-75).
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
  - @substrat-run/control-plane-client@0.18.0
  - @substrat-run/model-view@0.14.0

## 0.89.0

### Minor Changes

- cd15762: `substrat push` and `substrat preview create` no longer hold their request open while the platform builds: the platform accepts the build, and the push follows it to its version. A push that stops early loses nothing, since `substrat push --follow` picks the build up again. `SUBSTRAT_ASYNC_BUILD=0` waits as before.
- 8c78b04: - `substrat dev` and `substrat serve` refuse a call to a host `substrat.outbound` does not declare, as the platform does; `--any-outbound` sends it for that run.
  - `contracts` exports `undeclaredOutboundRefusal` and `EGRESS_HEADER`, the refusal a local run answers with.
  - The local connector hold answers with the shared refusal; nothing changes in what it says.
- 38d1f87: A named environment holds secret settings of its own (D-83, #3530). A setting the version it serves declares secret is given with `substrat environment set <name> <KEY>`, which asks for the value without echo or reads it from stdin, or on the environment's Settings tab. It is sealed before it is stored, listed by name only and never shown again, and delivered to the environment at once and on every serve; production's secrets are never carried. `KEY=value` is refused for a secret key and stores nothing. `HostAdmin.setEnvironmentSecret` and `openEnvironmentSecrets` are new, `setEnvironmentSetting` answers `hadSecret`, and an environment lists `secrets`. One new directory table, `environment_secrets`, empty until a secret is set.
- b5437b5: `substrat.entry.scopes: "new-supervised"` runs both scope classes in one app: the scopes it has stay one object each, and a new one starts behind the platform's supervisor. The generated entry exports the second class, and `substrat push` and `substrat serve` bind it. A push still asks the control plane first, and none ships supervised scopes yet.
- 7aad3ed: `DELETE /tenants/:t/connections/:id/bindings/:scope` and `substrat connection unbind` take one app off a shared connection, leaving the connection and its other apps.
- e793a5b: `substrat serve --peer` binds the apps it serves by contract: an app that uses a contract is admitted by the served app that offers it, as a tenant's install is. `contractUseMisfits` says where an offer does not fit a use. `serve` also runs a served app's declared build in that app's own directory, so a peer with a build starts.

### Patch Changes

- 0e2dbbe: `boundary-lint` and `substrat push` let an app's own connector file (`substrat.connectors`) call the `fetch` its context hands it; the global `fetch` there, and any `fetch` in module code, are still refused
- c334e0d: `model.json`, `openapi.json` and `asyncapi.json` write a nullable field one way whatever zod your lockfile resolves, and a release whose files carry the other spelling is no longer refused or counted as a breaking change. The first push of a new `npm create substrat` project works again.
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
  - @substrat-run/control-plane-client@0.17.0

## 0.88.0

### Minor Changes

- a2f0da0: `substrat client [dir]` writes the typed browser client an app declares as `substrat.client`, rendered by the model-emit it pins; `--check` exits 1 when the file has drifted. `substrat surface` holds it too.

### Patch Changes

- Updated dependencies [be34991]
- Updated dependencies [cc5ea32]
- Updated dependencies [6ce4608]
- Updated dependencies [16bd071]
- Updated dependencies [e326f84]
  - @substrat-run/contracts@0.253.0
  - @substrat-run/model-view@0.13.0
  - @substrat-run/control-plane-client@0.16.0

## 0.87.1

### Patch Changes

- b9b452c: `substrat serve` no longer now and then fails to start with `EADDRINUSE`: the port it picks for a worker is never one it serves on, a peer's, or the issuer's.
- Updated dependencies [586b68e]
- Updated dependencies [9b4fb38]
- Updated dependencies [95ead02]
- Updated dependencies [5b27b96]
- Updated dependencies [7746a8f]
  - @substrat-run/contracts@0.252.0
  - @substrat-run/model-view@0.12.0
  - @substrat-run/control-plane-client@0.15.0

## 0.87.0

### Minor Changes

- 731145b: One login per control plane: `substrat login --cp <url>` adds or replaces only that environment's login, and the others stay, so you can be signed in to more than one at once. Every command uses the login and default workspace of the control plane it resolves to, and never sends one environment's credential to another. `substrat login --list` shows the stored environments (no tokens), `substrat login --use <url>` picks the one used without `--cp`, and `substrat logout [--cp <url>]` removes one. An existing `~/.substrat/config.json` is read as one environment and kept.

### Patch Changes

- Updated dependencies [f44afc9]
- Updated dependencies [89b0727]
- Updated dependencies [22ca6c0]
- Updated dependencies [00afcf5]
- Updated dependencies [cb9640e]
  - @substrat-run/contracts@0.251.0

## 0.86.3

### Patch Changes

- 7a8debb: contracts: `DEPLOY_CLIENT_HEADER`, `deployClientHeader` and `deployClientOf`, the label a deploy client names itself with (D-66).
  cli: `substrat push` names itself and its version on the deploy request.
  control-plane-api: the deploy route writes one `deploy-build` line per build, accepted or waited for, with the client that asked.
- Updated dependencies [a0dce40]
- Updated dependencies [7a8debb]
- Updated dependencies [b1e5c87]
- Updated dependencies [08d3799]
- Updated dependencies [2896605]
- Updated dependencies [91b625f]
- Updated dependencies [60e2c97]
  - @substrat-run/contracts@0.250.0

## 0.86.2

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

## 0.86.1

### Patch Changes

- 017322a: `--help` / `-h` anywhere on the command line prints that command's usage and exits, reading no credential and sending nothing: `substrat push --help` used to start a push.
- Updated dependencies [2fd5b6f]
  - @substrat-run/contracts@0.248.0

## 0.86.0

### Minor Changes

- 2b7a4dc: A named environment has settings of its own (D-83, #3530). A person gives it a value for a setting the version it serves declares, neither a secret nor a model choice, with `substrat environment set <name> KEY=value` (`PUT /verticals/:slug/environments/:name/settings/:key`, `DELETE` or `substrat environment unset` to stop delivering it; `HostAdmin.setEnvironmentSetting`, audited with the key and never the value). It is delivered to the environment's scope at once and again on every serve, after what the app carries from production (`previewCarry`), so its own value wins, and production never sees it. `substrat environment ls` lists the keys. New in contracts: `setEnvironmentSettingBody`, `ENVIRONMENT_SETTINGS_MAX`, `ENVIRONMENT_SETTING_VALUE_MAX` and `settings` on an environment; in the kernel: `setEnvironmentSettingIn` and `APP_ENVIRONMENT_SETTINGS_COLUMNS`.
- 5b670f6: A pushed source snapshot names the files the platform's builder already holds by their SHA-256 instead of carrying them (#4196). The builder's image keeps its own checkout by content and lists it at `GET /source-builds/held-files`, behind the builder's `SOURCE_HELD_FILES` switch, off by default; `substrat push` asks for a snapshot of 2 MiB or more and sends the rest inline, and sends every file inline to a platform that lists none or no longer holds one it named.
- 3391b7f: `substrat push --follow <buildId>` picks up a build the platform accepted (`--async-build`) after the push that asked stopped following it, and follows it to its version without building or uploading again; a push that stops following names the command.

### Patch Changes

- af3f2f3: Production is only ever offered a release. A version with a semver prerelease part (`0.23.1-pr-1048.2` from a PR preview, `-test.<run>` from the test environment) is a preview or test build. The dashboard's "Waiting for production" card, an app's Deployments tab, the console's promote dialog, `substrat status` and `substrat promote --review-only` no longer offer one, or default to one, as the next production version. A promote still warns about a schema change from a prerelease it crosses. New in contracts: `isPrereleaseVersion`.
- Updated dependencies [2af1c05]
- Updated dependencies [2b7a4dc]
- Updated dependencies [5b670f6]
- Updated dependencies [af3f2f3]
- Updated dependencies [c223c24]
  - @substrat-run/contracts@0.247.0

## 0.85.2

### Patch Changes

- d504f6a: A push's snapshot no longer passes through the control plane's memory. `substrat push` writes the snapshot as the request's last key and says so (`x-substrat-snapshot: last`). The control plane then reads and judges only the fields before it, and streams the rest on to the builder, refusing the request as it streams if it leaves that shape: a key twice, a key after the snapshot, anything after the closing brace, or more than `SOURCE_REQUEST_BYTES_MAX` bytes. The builder refuses a request whose fields differ from the ones the control plane judged. A push of about 35 MB failed with Cloudflare error 1102 because the control plane held its snapshot as text and parsed at once. A CLI that does not send the header is read whole, as before. `@substrat-run/contracts` adds `sourceBuildScalars`, `sameSourceBuildScalars`, the header constants, `SOURCE_REQUEST_BYTES_MAX` and the optional `SourceBuildService.buildStream`.
- Updated dependencies [d504f6a]
  - @substrat-run/contracts@0.246.0

## 0.85.1

### Patch Changes

- Updated dependencies [5054c19]
- Updated dependencies [353ad2b]
  - @substrat-run/contracts@0.245.0

## 0.85.0

### Minor Changes

- ec0b09a: A manifest's `delegations` may give an acting app the person's own keys, `permissions: 'own'` (#3360), in place of a key list. It names `mcp`. Every module naming one actor declares the same form, and `own` beside a list is refused. The registry carries it to `substrat push`, the push boundary and the dashboard's delivery, which hands it to the team auth-server as the grant form #3360 added. `PERMISSIONS.md` renders it, the promote diff itemises a move onto it as a widening (`ownKeys`, `listed`), and the bump classifier ranks that move minor and flagged, and a move off it major. The peer door (vertical-host's worker door, the dev issuer's people) takes a declaration of either form and caps nothing by `own`, which never reaches it.
- 5b732ab: `substrat.dependencies`: one entry per other app an app depends on (`{ app, people? }`), which push folds into `calls` and `people` and records on the deploy manifest.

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
  - @substrat-run/model-view@0.11.0

## 0.84.0

### Minor Changes

- 9b11546: K-67, off by default: a generated entry's store call from a route of the app's own can be the signed-in person's without route code asking. `workerDoor` takes `storeCalls(env)`, which decides who a `door.storeCall` naming no `onBehalf` is for (`'person'` obtains the session's token as `onBehalf: 'session'` does, and keeps sessions' refresh tokens), and `onBehalf: 'app'` makes the app's call regardless. `renderEntry` (and `substrat entry`) writes it for an app declaring scope stores and routes, read from `SUBSTRAT_STORE_CALL_PERSON`, which the uploader binds only for the apps the control plane's `VERTICAL_STORE_CALL_PERSON` names (exact app IDs, none by default, never fleet-wide). `oidcRpAuthProvider` takes `keepRefreshTokens: false`: with a refresh store, nothing new is asked for or kept and logout still deletes a kept row; `sessionToken` answers `reauth` for a session that keeps no refresh token before it asks the issuer anything.

### Patch Changes

- Updated dependencies [64e5134]
- Updated dependencies [feaa989]
- Updated dependencies [9b11546]
  - @substrat-run/contracts@0.243.0

## 0.83.0

### Minor Changes

- f676c00: D-86: an app's worker may declare a public read (`substrat.publicRead`: `true` or `{ maxBytes }`). The push carries it on the manifest, the route read lifts it beside the outbound hosts (`RouteTarget.publicRead`), and the router hands it to the egress worker, which admits a `GET` or `HEAD` to an undeclared public host as a public read only behind `PUBLIC_READ=on`, off in every environment.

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

## 0.82.0

### Minor Changes

- eaebbfa: A named environment can be paired with an environment of another name of a target app (D-83, #3530). A person pairs it per target app with `substrat environment pair <name> <app> <env>` (`PUT /verticals/:slug/environments/:name/peer-pairs/:target`, `DELETE` to pair it by name again; `HostAdmin.setEnvironmentPeerPair`, audited), and every peer resolution then reaches that environment in place of the one of its own name. It is never production at either end and never falls back to the same-named environment. Off by default: a pairing can be made only on a control plane with `ENVIRONMENT_PAIRED_PEER_CALLS` set to `on` (`environmentPeerPairs`), and taking one away is never refused. New in contracts: `setEnvironmentPeerPairBody`, `PEER_PAIRS_PER_ENVIRONMENT_MAX`, and `peerPairs` on an environment; in the kernel: `setEnvironmentPeerPairIn`, `environmentPeerPairIn`, `APP_ENVIRONMENT_PEER_PAIRS_COLUMNS`.
- 647fe27: A named environment whose target app has no environment of its name can be answered from recorded calls (D-83, #3530). A person gives the environment a scrubbed recording of that app's answers with `substrat environment record <name> <app> <file>` (`PUT /verticals/:slug/environments/:name/peer-recordings/:target`, `DELETE` to take it away; `HostAdmin.setEnvironmentPeerRecording`, audited without the recording; the directory scrubs what it is given whatever its `scrubbed` mark says, `scrubbedPeerRecordingOf` in the kernel). The router answers a call whose operation and input match a recorded entry exactly and dispatches nothing (a recorded input keeps each redacted value as a digest of the original, so two inputs that differed never share an answer); a call the recording does not hold, or one made for a person, is refused, and production is never called in its place. Off by default: the router answers from a recording only with `ENVIRONMENT_RECORDED_PEER_CALLS` set to `on`, and until then such a call is refused as before. New in contracts: `peerRecording`, `scrubPeerRecording`, `answerFromPeerRecording` (both now async), `scrubJsonValue`, `digestScrubJsonValue`, and `peerRecordings` on an environment.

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
  - @substrat-run/model-view@0.10.0

## 0.81.0

### Minor Changes

- fe741d0: Each install can close an app's open sign-up for itself (#3378). `substrat.entry.signUp.setting` names a setting the provision module's `envSpec` declares, and not a secret. The door reads that install's resolved value and lets a newcomer in only when it is `open` or has no value. `closed`, or any other value, keeps them out, so a mistyped value never opens sign-up. With no `setting`, sign-up is open on every install, as before. `workerDoor`'s `signUp` takes `setting`. `renderEntry` renders it. `substrat entry` refuses a setting the `envSpec` does not declare, or declares secret, and refuses a pinned model-emit that does not render the setting.

### Patch Changes

- Updated dependencies [46f1028]
- Updated dependencies [7ada012]
- Updated dependencies [a656ccd]
- Updated dependencies [059f0e6]
  - @substrat-run/contracts@0.240.0

## 0.80.1

### Patch Changes

- 6c28cd1: The CLI's help and messages, the scaffold's README, help and agent rules, and both npm READMEs say app where they said vertical, and published module where they said engine (D-75). Commands, flags and package names are unchanged.
- Updated dependencies [902ac00]
- Updated dependencies [1fd6619]
- Updated dependencies [f23ca92]
- Updated dependencies [01b36d3]
  - @substrat-run/contracts@0.239.0

## 0.80.0

### Minor Changes

- f7f9233: A local run can serve the delivery broker through the platform's supervisor: `substrat.entry.broker: "supervised"`, off by default and only beside `substrat.entry.scopes: "supervised"`, makes the generated entry export the broker's supervisor and `substrat serve` bind it with the packaged broker. Every push path refuses the opt-in. `brokerFacetCodeFrom` also reads a broker facet published from a Text module (`BROKER_FACET_KEY`).
- f7f9233: A local `substrat serve` with a supervised broker sets its local-serve marker (`LOCAL_SERVE_MARKER_VAR`), and a scope supervisor holding the local platform credential reads it as a standalone script's evidence only with no control plane configured and the dev node pinned (`localServeStandalone`). Serve refuses a project that sets the marker itself.
- 79bc39d: The person contract gains a profile question (K-63): a dependent's door asks the master what a person it let in is called, keeps the name as the platform's profile copy beside their login rows, and removes it when the master erases the person, counting it on the erasure's receipt (`profiles`). Declared with `substrat.entry.people.profile`.

### Patch Changes

- 1b03c43: `environment rm --delete-data` now also deletes the script the environment served from, once its preview is reaped, and only past one guard: an environment script's own name, no scope or copy still on it, and nothing stranded. A script the guard keeps is named with the reason (`scriptKept`).
- e3a6b75: A listed app's named environment serves a newer major from a fresh script of its own, as production does: its data moves there once and the script it left keeps a rollback snapshot, and is deleted at a later serve once that snapshot has expired. A private app's environment still serves every version on its one script.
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

## 0.79.1

### Patch Changes

- Updated dependencies [df6a191]
- Updated dependencies [dbb7b4f]
  - @substrat-run/contracts@0.237.0

## 0.79.0

### Minor Changes

- 895ab40: `GET /store-drivers/:driver` reports where the first-rollout attestation gate stands for the driver's next rollout (`deployAttestation`), judged by the same function the gate uses, whether or not it is enforced; `substrat store-driver status` prints it as one line.

### Patch Changes

- Updated dependencies [e15f2ae]
- Updated dependencies [895ab40]
  - @substrat-run/contracts@0.236.0
  - @substrat-run/control-plane-client@0.14.0

## 0.78.0

### Minor Changes

- 311de1a: The computed bump reads `asyncapi.json` too (K-74): an event sent or received added is minor, removed or replaced is major, a sent event's ordering key, time to live or repeat-safety changed is major, and a subscription's own delivery policy is patch.
  `substrat changeset` and `--check` read it beside `model.json`, `openapi.json` and `PERMISSIONS.md`; a host ranking a listed promote, which holds no `asyncapi.json`, is unchanged.

### Patch Changes

- Updated dependencies [311de1a]
- Updated dependencies [2f55e01]
- Updated dependencies [5928fc6]
- Updated dependencies [3015eff]
- Updated dependencies [30a6a69]
- Updated dependencies [83f01d3]
- Updated dependencies [009aec8]
  - @substrat-run/model-view@0.9.0
  - @substrat-run/contracts@0.235.0

## 0.77.0

### Minor Changes

- dc779dc: Package the delivery broker's facet: `bundleBrokerFacet` in the CLI bundles the platform's broker from the packages a vertical pins into one module, and `brokerFacetCodeFrom` in adapter-cloudflare reads it for the broker supervisor. Nothing carries it in a push or a local run yet.

### Patch Changes

- Updated dependencies [0cd0ce5]
- Updated dependencies [dbb0db4]
- Updated dependencies [cf6b19a]
- Updated dependencies [6330a09]
- Updated dependencies [fe47c84]
  - @substrat-run/contracts@0.234.0

## 0.76.0

### Minor Changes

- afbf6a0: `substrat push` carries each import's declared receiver policy in the manifest's `importDelivery`, outside the permission registry, and `importDeliveryOfManifestJson` reads it back from a stored manifest.

### Patch Changes

- Updated dependencies [afbf6a0]
- Updated dependencies [469e099]
  - @substrat-run/contracts@0.233.0

## 0.75.1

### Patch Changes

- Updated dependencies [96a37a4]
  - @substrat-run/contracts@0.232.0

## 0.75.0

### Minor Changes

- e52d388: Open sign-up for a generated entry (`substrat.entry.signUp`): a stranger whose sign-in verified their address is let in with the role it names, and given the declared bootstrap shapes on the record its operation makes, only where nobody holds them yet (`grantEntityShapeUnheldIn`, `grantSignUpShapesLocal`, `bindNewcomer`, `workerDoor`'s `signUp`).

### Patch Changes

- Updated dependencies [33fcd4c]
- Updated dependencies [5df48d4]
- Updated dependencies [eb876b3]
- Updated dependencies [fedc0b9]
- Updated dependencies [f51992b]
  - @substrat-run/contracts@0.231.0

## 0.74.1

### Patch Changes

- Updated dependencies [aa83d58]
  - @substrat-run/contracts@0.230.0

## 0.74.0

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

- 7dc90f7: `substrat serve` runs an entry that declares `substrat.entry.scopes: "supervised"`: it packages the scope facet from the app's own pins and binds it as `SCOPE_FACET` beside a Worker Loader as `SCOPE_LOADER`. `substrat push` still refuses such an entry.
- Updated dependencies [3c6fc24]
- Updated dependencies [ac408ee]
- Updated dependencies [560f4b5]
  - @substrat-run/contracts@0.229.0

## 0.73.0

### Minor Changes

- 9f8a774: `substrat dashboard <path>` reads one of the dashboard's team routes as JSON with your browser login (`substrat dashboard apps`, `substrat dashboard apps/<appId>/members`). Reads only: the dashboard accepts the CLI's login on its team routes for `GET` and refuses any other method with it. The Substrat pane in Claude uses it for an app's traffic, people and settings.

### Patch Changes

- 0434719: Package a supervised entry's scope facet from the versions the vertical pins (`bundleScopeFacet`); nothing ships it yet, and push still refuses a supervised entry.
- 9f8a774: A refused promote now points at the Substrat pane (`/substrat` in Claude), the plugin's new name for the approvals pane.
- Updated dependencies [771d729]
  - @substrat-run/contracts@0.228.0

## 0.72.1

### Patch Changes

- 5d989d1: `substrat push`, `substrat preview create` and the platform build refuse an entry that declares `substrat.entry.scopes: "supervised"`, since the platform does not ship its facet yet and every scope call would fail.

## 0.72.0

### Minor Changes

- 65ad95f: A generated entry can serve its scopes through the platform's supervisor, with the app's modules running in a facet that has no network: declare `substrat.entry.scopes: "supervised"`. It is off by default, and an entry that declares nothing is rendered exactly as before. A supervised entry serves new scopes only: an object that already holds a scope is refused on every call. The facet module is derived from the provision module when the bundle is built (`renderScopeFacet`), and `scopeFacetCodeFrom` reads its bundle from `SCOPE_FACET`. `substrat push` does not ship the facet yet, so no deployed app can opt in.

### Patch Changes

- Updated dependencies [0bb7447]
  - @substrat-run/contracts@0.227.0

## 0.71.0

### Minor Changes

- 757a159: Container passes (D-85): a job declared in `substrat.jobs` with `placement: "container"` runs its passes in a platform-supplied container on a curated runtime. `substrat push` bundles each pass into the release, and the upload adds the pass box that starts the container and serves the pass its run, steps, files and end through the app's own scope host. A job may declare `publicRead` (D-86): GET and HEAD to public hosts with no credentials, capped and logged. `PERMISSIONS.md` renders each job's system grant beside the schedules'.
- 2e9e30d: `substrat push --require-generated-entry` (or `SUBSTRAT_REQUIRE_GENERATED_ENTRY=1`) refuses a vertical whose worker entry is written by hand, naming how to declare `substrat.entry`; off by default, so a hand-written entry still pushes.

### Patch Changes

- Updated dependencies [5417126]
- Updated dependencies [466355b]
- Updated dependencies [757a159]
- Updated dependencies [741944d]
- Updated dependencies [3722dcf]
- Updated dependencies [b8db919]
- Updated dependencies [3dfbdc0]
  - @substrat-run/contracts@0.226.0

## 0.70.0

### Minor Changes

- c5e1e81: A push to a named environment that has never served from a script of its own (`preview create --tag <name>`) is now judged by the migration and permission checkpoints against the version its preview serves, before anything is copied (D-83). Answer a refusal with `--version-id <id> --ack-permissions --ack-migrations --review <token>`, which binds the version already pushed. The acknowledgement is recorded with that environment's bind alone. Production and ordinary previews are unchanged.

### Patch Changes

- Updated dependencies [7560d7e]
- Updated dependencies [c5172a4]
  - @substrat-run/contracts@0.225.0

## 0.69.0

### Minor Changes

- 4b9a651: The platform build holds a declared worker entry to its declarations (D-76, #3525): beside the surface check it re-emits `substrat.entry` with the `@substrat-run/model-emit` the project pins and refuses a release whose committed entry is missing, stale or cannot be rendered, naming the file, its first differing line and `substrat entry`. A project that declares no `substrat.entry` keeps its hand-written entry and is not judged. `entryVerdict` is the check, exported from the CLI.

## 0.68.1

### Patch Changes

- Updated dependencies [9fb1665]
- Updated dependencies [8803a2e]
- Updated dependencies [f35dee5]
  - @substrat-run/contracts@0.224.0

## 0.68.0

### Minor Changes

- 206af78: `substrat push` (and `push --check`) and `substrat serve` refuse a declared generated entry (`substrat.entry`) that is missing or no longer matches what the project's pinned model-emit renders, naming `substrat entry` as the fix; a project with a hand-written entry is not judged.
- 4672ad5: A key granted after an install was provisioned now reaches the install's scope when the vertical keeps no owner of record. The reconcile that the sweep and `substrat scope provision` run for such a vertical refreshes the scope's entitlements, but only where the scope already enforces them. A scope's health answer now carries the keys projected into it. `substrat scope status` lists them next to the workspace's keys and names any difference, and `substrat entitlements grant` and `revoke` say how to apply the change to running installs (#3721).
- 74f641d: A prod promote of a release that changes which entitlement key its installs grant (one key dropped, another added) is now refused while a workspace it would move holds only the old key, because every operation of that workspace's installs would answer `not_found` afterwards. The refusal names the `substrat entitlements grant` that clears each workspace the caller may see. `acknowledge.entitlementChange` (`substrat promote --ack-entitlement-change`) promotes anyway (#3721).
- 21c6884: `substrat push --async-build` (or `SUBSTRAT_ASYNC_BUILD=1`) has the platform accept the build and answer at once, then follows it to its version and prints what a waited-for push prints (#2951). `POST /verticals/:slug/deploy` accepts the build when its client sends `Prefer: respond-async`, after the same pin and ownership checks, and answers 202 with where to follow it: `GET /verticals/:slug/deploy/:buildId`, readable by the workspace that pushed it. A control plane that cannot accept ignores the preference and builds while the client waits. The builder keeps the release's data-loss check and warnings on an accepted build's record. Without the flag, `substrat push` is unchanged.
- 06ef569: `substrat serve` gives a project that declares `usesModels` real Workers AI through your `substrat login`, as `substrat dev` does (#3420): the served worker's vars point the model host's `cloudflare` row at a loopback relay over short-lived, workspace-scoped model access, with `--tenant` and `--no-models` as on `dev`. A key the deploy config's vars or `.data/serve/.dev.vars` already set is kept.

### Patch Changes

- Updated dependencies [ac7d2b2]
- Updated dependencies [4672ad5]
- Updated dependencies [74f641d]
- Updated dependencies [21c6884]
- Updated dependencies [ded5691]
- Updated dependencies [2bb922f]
  - @substrat-run/contracts@0.223.0
  - @substrat-run/control-plane-client@0.13.0

## 0.67.1

### Patch Changes

- Updated dependencies [1641e0e]
- Updated dependencies [4679062]
  - @substrat-run/contracts@0.222.0

## 0.67.0

### Minor Changes

- 3e05673: The generated entry declares the person contract: `substrat.entry.people` takes a dependent's people from its master, and `substrat.entry.refreshTokens` lets a master's routes call another app as the signed-in person with `door.peerAs`.
- 3fab817: `substrat serve --peer <dir>[=<port>]` serves another app beside yours and carries peer calls between them as the platform does: the caller is named by `serve`, held to its declared `substrat.calls` and the chain depth, and the target's own door decides what runs. Each entry now runs in-process through the project's wrangler (`unstable_startWorker`), so every fetch the worker makes passes `serve`'s local egress.

### Patch Changes

- 9548210: `substrat serve --peer`: each served app signs in at the local issuer as an OIDC client of its own, named by its slug, and is told the issuer is shared, so a bearer minted for one app is refused by another and the person contract can tell the apps apart. A project served alone keeps `substrat-local` and its bearer path.
- Updated dependencies [1bbc33e]
- Updated dependencies [72ae27c]
- Updated dependencies [5b5400d]
- Updated dependencies [b38a31b]
- Updated dependencies [c860c25]
- Updated dependencies [5c87f3b]
- Updated dependencies [fde5b4a]
  - @substrat-run/contracts@0.221.0

## 0.66.1

### Patch Changes

- b07f45e: `substrat serve` binds a local bucket for the scope's attachments, under the name the host reads them by, so a vertical that keeps files can upload, read and remove them locally instead of being refused.
- Updated dependencies [5d5f3ed]
- Updated dependencies [289cd2f]
- Updated dependencies [1aa89fd]
  - @substrat-run/contracts@0.220.0

## 0.66.0

### Minor Changes

- 69c325b: D-81: a connector's secret field names the hosts its value may be sent to (`sentTo`), and `substrat push` and the control plane refuse one that names none or a host outside `outbound`. The `fetch` a vertical-defined connector is handed refuses a request elsewhere that carries the value, redirects judged hop by hop (`credentialBoundFetch` in the kernel). Scrive, Fortnox and Planima export where their credentials may go (`scriveCredentialHosts`, `fortnoxCredentialHosts`, `planimaCredentialHosts`), and the control plane's registrations declare every first-party connector's.
- 7bea491: An earlier major of a listed app takes additive releases on its own script (K-65, #3539). The promote names the major (`earlierMajor`, `substrat promote --earlier-major <N>`), and the version's label must be in it. Every gate is judged against the version that major's script runs, in place of prod's: the ranking within the major, the strand gate and the scope types over the installs on that script, the review binding, both checkpoints and the export breaks. The release moves neither `prod` nor the newest major. The control plane uploads it onto that major's script in place, and records it on that major's entry alone, compare-and-set on what the release read. A release into an earlier major that does not name it is still refused with `earlier_major_release`, and its refusal now says how to name it.
  Kernel: `HostAdmin.promoteVersion`'s `earlierMajor`, `setVerticalServing`'s `earlierMajor`, `earlierMajorReleaseTarget`, `releasedEarlierMajorJson`. Control-plane client: `promoteChannel`'s `earlierMajor`, `PromoteResult.earlierMajor`.
- 232fb4b: A serve into a named environment is judged by the migration and permission checkpoints against the version that environment serves, not production's (D-83). A change to either is refused until it is acknowledged for that serve (`substrat environment serve <name> --version <id> --ack-permissions --ack-migrations --review <token>`), and the acknowledgement is recorded with that environment's serve alone: one given in another environment, or on a promote to production, never counts. A promote to production is unchanged.
- fadc634: A named environment can be given connections of its own (D-83, #3530 step 6), a provider's sandbox for instance, as a choice its owner makes per environment: `substrat environment effects <name> own-connections` (`PUT /verticals/:slug/environments/:name/effects`). Its scope may then store, bind, poll and charge through connections it owns, and a vertical-defined connector's routed event goes through them. It never uses the tenant's connections, which are production's, and every other outside effect stays off. Without the choice, or once it is taken back with `… none`, the environment causes no outside effects, as every preview. Production's connections and doors do not change.
- 652bcd2: A plugin that takes its people from another app declares it in `substrat.people` (its master and how long it keeps an answer). `substrat push` refuses a kept time above 300 seconds and a master that `substrat.calls` does not name, and the door clamps its wiring to 300 seconds, so no setting lengthens the revocation bound (K-63).
- 2d5929c: The platform build refuses a release whose `model.json`, `openapi.json` or `PERMISSIONS.md` is not what its source emits, naming the file, its first differing line and the fix (D-76). `substrat surface [--check]` re-emits the three files, and `renderPermissionsMd` renders `PERMISSIONS.md` at the model-emit version a vertical pins.
- 37a4033: The platform build refuses a release whose source declares a model, an API document or a permission surface and whose revision does not carry `model.json`, `openapi.json` or `PERMISSIONS.md`, and one that declares a permission surface and pins no `@substrat-run/model-emit` with a `PERMISSIONS.md` renderer, naming the file and the fix (D-76). A new scaffold carries `model.json` and `PERMISSIONS.md`, and a studio project pins the scaffold's model-emit.

### Patch Changes

- c2f3be6: `substrat serve` serves the static files a push uploads (`runtimeNeeds.assets`, or an authored `wrangler.jsonc`'s `assets`) from the project's own directory, routed as the upload routes them, so a vertical keeping a `wrangler.jsonc` with assets now starts at all.
- Updated dependencies [53a581f]
- Updated dependencies [06cf84b]
- Updated dependencies [69c325b]
- Updated dependencies [f8dc58a]
- Updated dependencies [7bea491]
- Updated dependencies [cf0db46]
- Updated dependencies [232fb4b]
- Updated dependencies [fadc634]
- Updated dependencies [06d2e26]
- Updated dependencies [652bcd2]
- Updated dependencies [0b9b689]
- Updated dependencies [d7e511e]
- Updated dependencies [53755f7]
- Updated dependencies [7c1076e]
- Updated dependencies [f4e617e]
- Updated dependencies [7511bed]
  - @substrat-run/contracts@0.219.0
  - @substrat-run/control-plane-client@0.12.0
  - @substrat-run/model-view@0.8.0

## 0.65.0

### Minor Changes

- 2ede5c9: A named environment can serve from a script of its own (D-83, #3530 step 4), so it can run another version than production without its data being copied on every push. `substrat environment serve <name> --version <id>` (`POST /verticals/:slug/environments/:name/serve`) uploads the version onto the environment's own script and moves its preview's data there once; every later serve, `preview create --tag <name>` included, replaces that script in place and moves only the version. `substrat environment rm <name> --delete-data` deletes an environment with its data. Production's script, installs and channel do not change, and a command that names no environment still means production.
- 8cfaf7c: Scope types at push and promote (#2993 part 4). The permission registry a push carries now includes the vertical's declared scope types (`registry.scopeTypes`, left out when it declares none, so no existing permission digest moves). `substrat push` and the control plane refuse types that do not hold together, a type naming a scope store `runtimeNeeds.scopeStores` does not declare, and a declared scope store no type names. A module-less coordinator judges a provision of a vertical's typed scope by the types its deployed version declares, and records the type. A promote, or an in-place serve, of a version that leaves out a type some scope of the vertical holds is refused, whatever is acknowledged. The permission diff lists each scope type that changed, and `substrat promote` names the scope types each migration runs on.
- f1c0632: `substrat serve` runs a vertical's generated worker entry locally, in workerd under the project's own wrangler, as the platform runs it: one scope provisioned and seated with its sample world, sign-in at the dev issuer, and mail written to `.data/outbox`. The Todo demo runs this way and no longer has a node dev server. Contracts exports the dev node's ids the generated entry answers from (`DEV_NODE_TENANT_ID`, `DEV_NODE_SCOPE_ID`) and the outbox mail files (`outboxMailOf`, `outboxMailSettlement`), which adapter-sqlite's `devMailOutbox` now writes through.
- 05279ae: A scope-store call needs a proof an operation minted (K-64, #2996). A vertical declares the permission key each store operation is called under on its permission surface (`definePermissions({ stores: [{ binding, operations: { <operation>: '<key>' } }] })`); the keys are in `PERMISSIONS.md` and the permission digest, and `substrat push` refuses a declared scope store with no keyed operation. An operation calls `ctx.storeProof(binding, operation)`, which checks the key and records a proof in its own transaction, and host code passes it as the third argument of `getScopeStore(...).invoke(operation, input, proof)`. The store's door spends it on the scope's queue before the call (one call, by the same principal, within a minute) and refuses a call without one; the router refuses a call that carries none. Breaking for a caller of `StoreStub.invoke`, which now takes the proof.

### Patch Changes

- Updated dependencies [c35d74d]
- Updated dependencies [2ede5c9]
- Updated dependencies [70ec2b4]
- Updated dependencies [160b373]
- Updated dependencies [8cfaf7c]
- Updated dependencies [f1c0632]
- Updated dependencies [05279ae]
  - @substrat-run/contracts@0.218.0

## 0.64.0

### Minor Changes

- fd1e996: An app has environments (D-83, #3530 step 3): production, which every app has and which is what runs today, and each name its owner puts on a tagged, pinned preview. `substrat environment ls`, `add <name>` and `rm <name>` and `GET/POST/DELETE /verticals/:slug/environments` list, name and unname them; `HostAdmin.listEnvironments` answers production first with no step by anyone. A named environment's preview stays pinned and is not reaped until the name is taken off. A command that names no environment still means production.
- a34d827: `substrat entry [dir] [--check]` emits the generated worker entry `substrat.entry` declares, rendered by the `@substrat-run/model-emit` the project pins, and `--check` exits 1 when the checked-in entry has drifted.
- 2ba3690: `substrat entry` passes `substrat.entry.door` and `substrat.entry.host` to the emitter, and refuses a pinned model-emit that would drop either.
- d99ca35: contracts: `DEV_OUTBOUND_ENV` and `devOutboundOf`, the declared outbound hosts `substrat dev` hands a dev process.
  vertical-host: `localConnectorCalls`, `heldToOutbound`, `connectorDoorOf` and `mountConnectorCalls`, so a local run calls a connector through the routes a deployment serves, held to the declared hosts.
  control-plane-api: `devConnectorPlatform`, the control plane's connector proxy run over a dev server's SQLite host.
  cli: `substrat dev` hands the dev script `substrat.outbound` as `SUBSTRAT_DEV_OUTBOUND`.
- 7585f4b: contracts: the connector recording format, `scrubRecording`, `DEV_CONNECTORS_ENV` and `devConnectorModeOf`.
  adapter-sqlite: `devConnectorNetwork`, a local connector run's network: live, recorded to `.data/`, or replayed from a recording.
  cli: `substrat dev --connectors record|replay`, and `substrat recording scrub` to make a recording fit to commit.
- 8cb1f88: model-emit: a generated entry with a routes module hands it `grantDeclaredShape`, which gives a person every bootstrap shape the provision module declares on a record a route has just linked to them, and the entry exports `hostFor`.
  boundary-lint: R10 reads the entry `substrat push` deploys, an authored `wrangler.jsonc`'s top-level `main` when there is no `runtimeNeeds`, and exports that rule, normalized, as `deployedEntryOf`.
  cli: `substrat entry` accepts an authored `wrangler.jsonc`'s `main` as the deployed entry, as `tools/entry-emit.mts` does; the `runtimeNeeds` hint names meridian's generated entry as the reference.
- d8fbc54: A listed app takes no breaking promote within its major (K-65, #3539). A promote of a listed app is ranked by the rules `substrat changeset` writes with, and one ranked major, or one that cannot be ranked, is refused unless its semver major is greater than the version it replaces. No acknowledgement passes it, and a private app's promote is not judged.
  `@substrat-run/model-view/bump` is the classifier, moved from the CLI so a host can import it; `@substrat-run/cli` re-exports it unchanged.
  `substrat push` carries the vertical's `model.json`, `openapi.json` and `PERMISSIONS.md` verbatim in the manifest's new optional `artifacts`, and leaves them out with a warning when the stored manifest would pass the size bound. The control plane keeps them for a listed vertical only.
  Kernel: `releaseWithinMajorRefusal`, `breakingWithinMajorRefusal`, `majorOf` and `releaseArtifactsOf`. Both hosts refuse in the unit that moves the channel, where the listing is read. Contract tests: `listedReleaseContractSuite`.
- 47b178c: A listed app's new major is served from a script of its own, beside the major it supersedes (K-65, #3539 part 2). The control plane's promote uploads it as a fresh script, `<stem>_m<major>`, and records the script the app was served from as an earlier major, with its end date: 90 days after the new major's first serve, or the later date stated with `substrat promote --earlier-major-ends <date>` (`earlierMajorEndsAt`). Every install of the earlier major stays on its script, with its data, and dispatches under that version's outbound hosts, peer calls and stores; new installs are born on the new major. An app that never releases a second major keeps its one script and name. This lifts the `new_major_unserved` refusal for a version the control plane can serve that way; a release into an earlier major than prod's is refused with `earlier_major_release`.
  Contracts: `Vertical.earlierMajors`, `earlierMajor`, `MAJOR_END_MIN_DAYS`, and `VerticalServingState.earlier`. Kernel: `HostAdmin.promoteVersion`'s `servesMajors`, `setVerticalServing`'s `supersede`, `ServingPointer.earlier`, `majorEndsAt`, `majorEndRefusal`, `earlierMajorsOf`, `supersededMajorsJson`, `SCRIPT_SERVING_VERSION_SQL`, `ON_EARLIER_MAJOR_SQL`, `EARLIER_MAJOR_RELEASE_REASON`. Control-plane client: `promoteChannel`'s `earlierMajorEndsAt`. Control-plane API: `majorServingRefFor`.
- f1ace58: ticket0 runs on a generated entry (#3524). `workerDoor` takes `services` (service accounts minted at provision, recorded in the identity directory, acted as with `door.service`), `ownerClaim`, `admitByAddress: false` and `unbind`, and hands a vertical's routes `door.caller`, `door.subject`, `door.liveReads` and `door.inviteDesk`. `renderEntry`, `pnpm lint:entry` and `substrat entry` read `substrat.entry.services` with the provision module's `SERVICE_ROLES`, and tell the host about them. `@substrat-run/adapter-cloudflare/client-context` exports `cloudflareClientContext` without loading `cloudflare:workers`. ticket0 serves the same routes as before, in the same order.

### Patch Changes

- 6ae1465: The bump classifier compares `anyOf`, `oneOf` and `allOf` alternatives as sets (#3569): reordering a union ranks no change, a removed or added alternative is ranked by which way it bends, and a `oneOf` change ranks below major only where its branches provably cannot overlap. `substrat changeset`, `lint:changeset-bump` and the promote check of a listed app all gain it.
- c371644: Dependency updates: better-sqlite3 13.2.0, @babel/parser 7.29.15, Web Awesome 3.15.0, ai 7.0.179 and its OpenAI-compatible provider 3.0.94.
- Updated dependencies [fd1e996]
- Updated dependencies [18dfdd1]
- Updated dependencies [03cfce7]
- Updated dependencies [6ae1465]
- Updated dependencies [eca063b]
- Updated dependencies [5a7c352]
- Updated dependencies [d99ca35]
- Updated dependencies [7585f4b]
- Updated dependencies [d3fd2fe]
- Updated dependencies [8cb1f88]
- Updated dependencies [07c5d54]
- Updated dependencies [d8fbc54]
- Updated dependencies [ad571cd]
- Updated dependencies [79128be]
- Updated dependencies [2997564]
- Updated dependencies [47b178c]
- Updated dependencies [a7adfc9]
  - @substrat-run/contracts@0.217.0
  - @substrat-run/model-view@0.7.0
  - @substrat-run/boundary-lint@0.10.0
  - @substrat-run/control-plane-client@0.11.0

## 0.63.1

### Patch Changes

- 80a2aa4: Every table walk leaves out the tables a runtime keeps for itself: `_cf_*` and now `_litestream_*`, which celld adds to every Durable Object and Litestream to a replicated SQLite file (#3499). They are not listed, counted, dumped, loaded, dropped or measured by the data-loss fence. A migration or `ctx.sql` statement creating a table under either prefix is refused. contracts exports `isRuntimeTable` and `RUNTIME_TABLE_PREFIXES`.
- Updated dependencies [0c989be]
- Updated dependencies [dd02b09]
- Updated dependencies [2f73fad]
- Updated dependencies [da60535]
- Updated dependencies [33d7f4e]
- Updated dependencies [80a2aa4]
- Updated dependencies [ac1eb7b]
  - @substrat-run/contracts@0.216.0

## 0.63.0

### Minor Changes

- 508692d: `substrat dev` reaches real Workers AI through your `substrat login`: a project with `usesModels` gets a loopback relay over short-lived, workspace-scoped model access, and no Cloudflare token (#3420). The control plane issues that access and files each call on the workspace's model usage ledger; the client gains `issueModelAccess()`; the template's agent rules say so.
- 5f58671: A store-driver approval names the release's foundation version beside its schema (#3175). This is for a driver that rewrites its level-0 foundation in place when it wakes a store. `substrat store-driver approve` takes `--foundation <n>`, the approval records it and keeps it fixed for those bytes, and the approval result and `store-driver status` show it beside the current good release's. `substrat.selfcheck` may answer `foundation`, and the canary refuses a release whose reported foundation differs from the approved one. A rollout, rollback, return or script build that would lower the foundation a script runs is refused, as it is for the schema. A driver with no foundation leaves the field out.

### Patch Changes

- 1c3b47f: `RUNTIME_BASELINE` advances from 2026-06-01 to 2026-08-06: a vertical built with `substrat.runtimeNeeds` gets the newer compatibility date on its next push (#636).
- Updated dependencies [c4253aa]
- Updated dependencies [508692d]
- Updated dependencies [d923f9b]
- Updated dependencies [0516ad7]
- Updated dependencies [5db4c15]
- Updated dependencies [1c3b47f]
- Updated dependencies [5f58671]
- Updated dependencies [cc4a402]
- Updated dependencies [7dcef43]
  - @substrat-run/contracts@0.215.0
  - @substrat-run/control-plane-client@0.10.0

## 0.62.7

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/control-plane-client@0.9.14
  - @substrat-run/model-view@0.6.65

## 0.62.6

### Patch Changes

- Updated dependencies [b6ac54e]
  - @substrat-run/contracts@0.213.0
  - @substrat-run/control-plane-client@0.9.13
  - @substrat-run/model-view@0.6.64

## 0.62.5

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/contracts@0.212.0
  - @substrat-run/control-plane-client@0.9.12
  - @substrat-run/model-view@0.6.63

## 0.62.4

### Patch Changes

- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0
  - @substrat-run/control-plane-client@0.9.11
  - @substrat-run/model-view@0.6.62

## 0.62.3

### Patch Changes

- Updated dependencies [5c87d2a]
  - @substrat-run/contracts@0.210.0
  - @substrat-run/control-plane-client@0.9.10
  - @substrat-run/model-view@0.6.61

## 0.62.2

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/control-plane-client@0.9.9
  - @substrat-run/model-view@0.6.60

## 0.62.1

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0
  - @substrat-run/control-plane-client@0.9.8
  - @substrat-run/model-view@0.6.59

## 0.62.0

### Minor Changes

- 98e8423: Preview forks can copy less than all of prod (#3232). `substrat preview create --sample <n>` copies the newest n rows of each table, among those whose parents it copied, and the events, attachments, grants and links about them. `--max-rows <n>` counts the rows a fork would copy before it starts and refuses it above n, with the count and the largest tables; `--sample-over-cap <n>` copies that sample instead. The generated deploy workflow passes them from the `SUBSTRAT_PREVIEW_SAMPLE`, `SUBSTRAT_PREVIEW_MAX_ROWS` and `SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP` repository variables; unset, a preview copies prod whole as before.

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/control-plane-client@0.9.7
  - @substrat-run/model-view@0.6.58

## 0.61.1

### Patch Changes

- Updated dependencies [5244ed9]
- Updated dependencies [03d8f69]
- Updated dependencies [866be58]
  - @substrat-run/contracts@0.206.0
  - @substrat-run/control-plane-client@0.9.6
  - @substrat-run/model-view@0.6.57

## 0.61.0

### Minor Changes

- d7a79e5: Pull request previews are on request by default. Each preview forks prod's data, which is billed per row written, so previewing every push to every PR is now something a repo asks for. The generated deploy workflow defaults to `previews: 'on-request'`, and `substrat init --ci github` writes it unless you pass `--previews every-pr`. In the dashboard, setting up a repo commits the on-request workflow unless Preview every PR is ticked. That now includes a repo whose workflow was already committed, and one linked before the choice existed. Only a repo where somebody chose every PR on an earlier run keeps it. A workflow already committed keeps previewing every PR until its deployment is updated.
- af44e9e: Pull request previews can be opt-in. The generated deploy workflow takes `previews: 'on-request'`, which previews only a PR labelled `preview`, and contracts adds the "No preview yet" comment it pairs with. `substrat init --ci github --previews on-request` writes it. In the dashboard, a repo set up for the first time previews on request: each new PR's comment links to a Build preview page that labels the PR through the GitHub App. Two kinds of repo keep previewing every PR: one linked before this change, and one whose deploy workflow was already committed when it is set up (by hand, or before repo links existed). The setup card's Preview every PR switches between the two.

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/control-plane-client@0.9.5
  - @substrat-run/model-view@0.6.56

## 0.60.6

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0
  - @substrat-run/control-plane-client@0.9.4
  - @substrat-run/model-view@0.6.55

## 0.60.5

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/control-plane-client@0.9.3
  - @substrat-run/model-view@0.6.54

## 0.60.4

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/boundary-lint@0.9.2
  - @substrat-run/control-plane-client@0.9.2
  - @substrat-run/model-view@0.6.53

## 0.60.3

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0
  - @substrat-run/control-plane-client@0.9.1
  - @substrat-run/model-view@0.6.52

## 0.60.2

### Patch Changes

- 53679f8: A store driver's canary fixture may hold up to 300 rows (`STORE_CANARY_FIXTURE_MAX_ROWS`, was 200), so it can carry a real graph repository: 240 foundation rows and a first write. The canary moves a fixture a row a page each way, so 300 rows is the 300-page store move one request is allowed (D-69).
- c6057cb: A promote refused until someone acknowledges it (a permission, migration or export-break change, or a stale review) now ends by saying it waits on a person, and where to answer it: the Substrat approvals pane, or `substrat promote <slug> --review-only`. The `--ack-*` line and its `--review` token are printed as before.
- Updated dependencies [53679f8]
- Updated dependencies [5f0276e]
- Updated dependencies [d08db0d]
- Updated dependencies [f648aa8]
  - @substrat-run/contracts@0.200.0
  - @substrat-run/control-plane-client@0.9.0
  - @substrat-run/model-view@0.6.51

## 0.60.1

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0
  - @substrat-run/control-plane-client@0.8.1
  - @substrat-run/model-view@0.6.50

## 0.60.0

### Minor Changes

- e52951e: A builder can start a code review of a vertical its workspace owns once staff grant the workspace the `review` entitlement: `substrat review upload` names the vertical (`--slug`, default the project's) and prints the record with `--json`, and `substrat review <id>` and `list` read the workspace's reviews. A workspace has at most five reviews in progress and fifty in a 30-day window, and a review's model usage is metered to it. `review` joins `PLATFORM_ENTITLEMENT_KEYS`, so no vertical can declare it.
- 67d3b63: `substrat promote --review-only` reads what a promote to prod would change without promoting, and `substrat status` shows what prod serves, the promote waiting and what it needs, previews and recent failures; a builder may now read a promote's impact before promoting.
- f57381d: A version's declared delegations travel in its permission registry: `substrat push` refuses a delegated key no module declares or one reserved to a system principal, the permission digest moves when a delegation changes (and stays put for a vertical that declares none), the promote diff lists each change by actor, keys and channels, and the control plane serves them on a version's flow.
- e52951e: `substrat changes` lists a vertical's open changes, whichever provider holds them: its GitHub pull requests, or a studio project's chat branches, each with its checks and its preview (`GET /verticals/:slug/changes`, for a builder and the dashboard's team credential alike). A repository that cannot be read answers why instead of failing, and checks the GitHub App may not read show as `unknown` with the reason.

### Patch Changes

- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [70d8dc5]
- Updated dependencies [67d3b63]
- Updated dependencies [f57381d]
- Updated dependencies [e52951e]
  - @substrat-run/contracts@0.198.0
  - @substrat-run/control-plane-client@0.8.0
  - @substrat-run/model-view@0.6.49

## 0.59.2

### Patch Changes

- ad74d85: `substrat login`'s choice of default workspace moves into `loginWorkspace` in the login module, unchanged in behaviour.
- c02f6eb: `packedFilesOf` and `packStoreDriverDir` take an optional `limits` (files, code modules, bytes), defaulting to `STORE_RELEASE_LIMITS`, the control plane's own limits. `substrat store-driver upload` behaves as before.

## 0.59.1

### Patch Changes

- Updated dependencies [2fd76c2]
- Updated dependencies [361c67b]
  - @substrat-run/contracts@0.197.0
  - @substrat-run/control-plane-client@0.7.0
  - @substrat-run/model-view@0.6.47

## 0.59.0

### Minor Changes

- 12933eb: An app can declare the issuer scopes its machine client needs, as `substrat.issuerScopes` in package.json (for example `["read:users", "users:provision"]`), and `substrat push` carries the declaration in the manifest. A sign-in scope or a malformed one is refused before upload. The team auth-server gains the two platform-gated routes that register, converge and remove one machine client per app, bounded by `MACHINE_SCOPES`. Nothing registers a client at install yet: the dashboard half follows.

### Patch Changes

- 8757b2c: `substrat changeset` reads the "Other verticals" section of `PERMISSIONS.md`: a peer gaining a key or an operation is a flagged minor, where the section used to be judged as breaking.
- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0
  - @substrat-run/control-plane-client@0.6.18
  - @substrat-run/model-view@0.6.46

## 0.58.9

### Patch Changes

- 7ce7202: A clean-room preview created with `seed: true` holds the version's sample world, and anyone on the team signs in to it by picking a persona at the control plane's persona issuer (#3108). The builder studio's Run asks for one. A version that declares no world gets an `unseeded` preview, which `preview create` marks.
- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0
  - @substrat-run/control-plane-client@0.6.17
  - @substrat-run/model-view@0.6.45

## 0.58.8

### Patch Changes

- Updated dependencies [0dab770]
  - @substrat-run/contracts@0.194.0
  - @substrat-run/control-plane-client@0.6.16
  - @substrat-run/model-view@0.6.44

## 0.58.7

### Patch Changes

- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0
  - @substrat-run/control-plane-client@0.6.15
  - @substrat-run/model-view@0.6.43

## 0.58.6

### Patch Changes

- @substrat-run/contracts@0.192.0
- @substrat-run/control-plane-client@0.6.14
- @substrat-run/model-view@0.6.42

## 0.58.5

### Patch Changes

- @substrat-run/contracts@0.191.0
- @substrat-run/control-plane-client@0.6.13
- @substrat-run/model-view@0.6.41

## 0.58.4

### Patch Changes

- Updated dependencies [126435e]
- Updated dependencies [de51bee]
  - @substrat-run/boundary-lint@0.9.1
  - @substrat-run/contracts@0.190.0
  - @substrat-run/control-plane-client@0.6.12
  - @substrat-run/model-view@0.6.38

## 0.58.3

### Patch Changes

- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/contracts@0.189.0
  - @substrat-run/boundary-lint@0.9.0
  - @substrat-run/control-plane-client@0.6.11
  - @substrat-run/model-view@0.6.37

## 0.58.2

### Patch Changes

- Updated dependencies [da48705]
  - @substrat-run/contracts@0.188.0
  - @substrat-run/control-plane-client@0.6.10
  - @substrat-run/model-view@0.6.36

## 0.58.1

### Patch Changes

- 96f8f4d: `substrat review <id>` says how many more files a cut not-sent or deleted list leaves out.
- Updated dependencies [c31c3d6]
  - @substrat-run/contracts@0.187.0
  - @substrat-run/control-plane-client@0.6.9
  - @substrat-run/model-view@0.6.35

## 0.58.0

### Minor Changes

- 65c1174: `substrat review <id>` prints a hosted review in the checklist's report shape, and `--wait` polls until the plane's reader half has run.

### Patch Changes

- 179b4ae: `substrat push` and `substrat preview create` refuse a source with no `pnpm-lock.yaml` before uploading, and the generated deploy workflow installs with pnpm alone, because the platform's build does.
- 5ece1dc: `substrat review <id>` strips terminal control characters from everything it prints.
- Updated dependencies [589ae99]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0
  - @substrat-run/control-plane-client@0.6.8
  - @substrat-run/model-view@0.6.34

## 0.57.7

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0
  - @substrat-run/control-plane-client@0.6.7
  - @substrat-run/model-view@0.6.33

## 0.57.6

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0
  - @substrat-run/control-plane-client@0.6.6
  - @substrat-run/model-view@0.6.32

## 0.57.5

### Patch Changes

- Updated dependencies [aa567d3]
  - @substrat-run/contracts@0.183.0
  - @substrat-run/model-view@0.6.31
  - @substrat-run/control-plane-client@0.6.5

## 0.57.4

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0
  - @substrat-run/control-plane-client@0.6.4
  - @substrat-run/model-view@0.6.30

## 0.57.3

### Patch Changes

- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0
  - @substrat-run/control-plane-client@0.6.3
  - @substrat-run/model-view@0.6.29

## 0.57.2

### Patch Changes

- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0
  - @substrat-run/control-plane-client@0.6.2
  - @substrat-run/model-view@0.6.28

## 0.57.1

### Patch Changes

- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0
  - @substrat-run/control-plane-client@0.6.1
  - @substrat-run/model-view@0.6.27

## 0.57.0

### Minor Changes

- dff2043: A push judges its scope stores by the driver registry of the control plane it talks to (#2813): `GET /store-drivers?vertical=` returns the registry as that vertical is judged by it, and `substrat push --store-drivers <file.json>` (also on `--check`) judges by a registry of your own.

### Patch Changes

- 251a62b: `substrat push` reads the control plane's store-driver registry dropping keys it does not know, so a newer plane does not fail the push; a `--store-drivers` file stays strict.
- 6984d2a: A store driver answers the reserved `substrat.selfcheck` with the catalog its built runtime serves, and a release carries a canary fixture at `driver_<package>/substrat_canary.json`. The rollout canary imports that fixture, expects it exported back unchanged, and refuses a release whose runtime does not build over it or serves another catalog than its approval records. `scopeStoreRunnerContractSuite` takes the driver's whole `catalog` and holds `substrat.selfcheck` to it. `substrat store-driver upload` counts the fixture's package as the control plane does.
- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [dff2043]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0
  - @substrat-run/control-plane-client@0.6.0
  - @substrat-run/model-view@0.6.26

## 0.56.0

### Minor Changes

- 90ca456: The `graph` store driver is registered in `STORE_DRIVERS`, on D-67, which is admitted in `STORE_DRIVER_ADMITTED_ISOLATION_LIFTS`. A push that declares `driver: 'graph'` now passes `substrat push`'s check and the control plane's. No release of the driver is approved yet, so a hosted push, serve or raw version publish (`POST /verticals/:slug/versions`) that declares it is refused before anything is uploaded or published; the raw publish now puts a version's store scripts in place first, as a push does. With a driver registered, backup, wipe and erasure refuse (503) a scope whose running version cannot be told where a version of its vertical declared a store. Once a graph store holds data, never roll the control plane back below this release: an older one skips stores in backup, wipe and erasure.
- dcaad5c: `substrat store-driver publish` uploads a driver release, waits for its approval (`--wait`) and rolls it out, and can be run again to continue a partial rollout.

### Patch Changes

- 90ca456: A store driver registration may name the verticals it serves and mark its erasure pending. The graph driver serves none yet, and a subject erasure that would reach a graph store refuses (501) and keeps the key. `substrat push` refuses a vertical the driver does not serve.
- cf37070: `substrat push --check` refuses a scope store whose driver does not serve the vertical, as `substrat push` does.
- 90ca456: A store-driver release counts only code toward its 1000-module limit (D-68): a file Python can import or load (`.py`, `.pyc`, `.so`, also a versioned `.so.1.2`), by the new `isPythonCodeModule`. A data file beside it, such as a time zone file, counts toward the 10 MiB byte limit and the new 4000-file limit (`STORE_RELEASE_MAX_FILES`) only, and the module rule still judges its name. `substrat store-driver upload` counts the same way when it walks the release, and stops at the byte limit as soon as it is passed.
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
  - @substrat-run/control-plane-client@0.5.5
  - @substrat-run/model-view@0.6.25

## 0.55.4

### Patch Changes

- 2735bca: `substrat push --check` now refuses a declared scope store the push would refuse.
- 8d5d1a2: A scope dump carries each module table's own indexes and guard triggers, and a restore puts them back, so a module's own invariants come back with a restore; the restore's admin row says what was carried and which triggers were left out.
- Updated dependencies [74b0e7a]
- Updated dependencies [1e8abe0]
- Updated dependencies [3630807]
- Updated dependencies [e1ce6d8]
- Updated dependencies [ab8f9c2]
- Updated dependencies [8d5d1a2]
- Updated dependencies [be155c1]
  - @substrat-run/contracts@0.176.0
  - @substrat-run/control-plane-client@0.5.4
  - @substrat-run/model-view@0.6.24

## 0.55.3

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0
  - @substrat-run/control-plane-client@0.5.3
  - @substrat-run/model-view@0.6.23

## 0.55.2

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0
  - @substrat-run/control-plane-client@0.5.2
  - @substrat-run/model-view@0.6.22

## 0.55.1

### Patch Changes

- 6583c0e: `substrat push` and `preview create` wait out a busy platform builder: a submit refused with `409 project operation already in progress` is retried with backoff for about eight minutes before the push fails.
  - @substrat-run/contracts@0.173.0
  - @substrat-run/control-plane-client@0.5.1
  - @substrat-run/model-view@0.6.21

## 0.55.0

### Minor Changes

- d901b9a: `substrat entitlements list|grant|revoke` manages a workspace's entitlement keys (grant takes `--plan`, `--expires`, `--quota`); the client gains `revokeEntitlement` and path-encodes a key containing a slash.

### Patch Changes

- Updated dependencies [d901b9a]
- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
  - @substrat-run/control-plane-client@0.5.0
  - @substrat-run/contracts@0.172.0
  - @substrat-run/model-view@0.6.20

## 0.54.2

### Patch Changes

- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0
  - @substrat-run/control-plane-client@0.4.2
  - @substrat-run/model-view@0.6.19

## 0.54.1

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0
  - @substrat-run/control-plane-client@0.4.1
  - @substrat-run/model-view@0.6.18

## 0.54.0

### Minor Changes

- 3e1c96e: A failed control-plane call exposes the request id the plane stamped (`ControlPlaneError.requestId`), and the CLI prints it as a `request id:` line after the error.

### Patch Changes

- Updated dependencies [3e1c96e]
- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/control-plane-client@0.4.0
  - @substrat-run/contracts@0.169.0
  - @substrat-run/model-view@0.6.17

## 0.53.0

### Minor Changes

- e34da92: A connection landing can declare `bind: 'on-request'`: the connector pass then grants and binds nothing for it, so a scope can bind its own connection with its own options. Leaving `bind` out keeps today's behaviour (`every-install`), and the permission digest of a vertical that declares no on-request landing does not move. `substrat push` now sends each module's landings with the deploy manifest, and the control plane refuses a push whose registry disagrees with them about a landing's mode.

### Patch Changes

- e5f9bb4: `substrat push` leaves the tests and changelogs of a monorepo's dependency packages out of the submitted source, and a failure answered with an HTML error page now prints the page's title and error code.
- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0
  - @substrat-run/control-plane-client@0.3.19
  - @substrat-run/model-view@0.6.16

## 0.52.1

### Patch Changes

- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0
  - @substrat-run/control-plane-client@0.3.18
  - @substrat-run/model-view@0.6.14

## 0.52.0

### Minor Changes

- 9499b29: Build releases on the platform from tenant projects stored in GitHub or Cloudflare Artifacts. CLI push and preview submit source snapshots, and builder projects use the same repository and release pipeline with pinned source and toolchain provenance.

  This changes the deploy protocol: client-built module uploads and the builder's R2 Git bundles are no longer supported. Deploy the source builder and control plane together, then update the CLI. Existing builder projects are not migrated.

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0
  - @substrat-run/control-plane-client@0.3.17
  - @substrat-run/model-view@0.6.13

## 0.51.0

### Minor Changes

- 7df34ee: Allow application owners to publish a versioned Markdown description with `substrat.concept` in package.json. The CLI includes only the explicitly selected file, bounded to 64 KiB and confined to the application directory. The control plane exposes the published snapshot using the existing owner and listed-application visibility rules.

  The dashboard's Ask assistant can query the running application's description by section, with version checks, bounded pagination, and redaction before text is split into pages. Existing releases without a published description remain supported.

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0
  - @substrat-run/control-plane-client@0.3.16
  - @substrat-run/model-view@0.6.12

## 0.50.0

### Minor Changes

- 97865c6: The CLI works on Windows.

  - **`substrat push` builds with your project's own wrangler, and wrangler must be installed in the project.** The push used to run `npx wrangler`, which failed on Windows with `spawnSync npx ENOENT` before it built anything. Where a project had no wrangler, `npx` also silently downloaded the newest one, so a deploy's bundle depended on the day it was built. The push now resolves `wrangler` from the vertical's `node_modules` (or a parent's, for a workspace) and runs it with Node, with no shell. Paths with spaces or non-ASCII letters reach it intact on every OS. **A project without wrangler is refused with the command to add it** (`npm install --save-dev wrangler`). `npm create substrat` now adds it to a new project, together with `@cloudflare/workers-types` 5, which current wrangler requires. The build line names the version it used: `building Worker with wrangler 4.x …`. Your build command (`runtimeNeeds.build`, or `build.command`) still finds the tools your project installs, such as `vite` or `tsc`: the project's `node_modules/.bin` comes first on its PATH, as it did under `npx`, also when the CLI is installed globally. Wrangler 4 needs Node 22 or later. Yarn Plug'n'Play projects need `nodeLinker: node-modules`.
  - **`substrat login` opens the whole sign-in URL on Windows.** It went through `cmd /c start`, which cut the URL at its first `&`, and the sign-in page answered "bad cli request". It now opens the URL directly. On a machine with no browser opener (a headless Linux box without `xdg-open`), login no longer crashes; it prints the URL to visit.
  - **`substrat login` works without a terminal** (a coding agent, piped input, CI, Git Bash in its own mintty window). It used to wait for an answer that could never come, then exit 0 having saved nothing. Without a terminal it now asks nothing. The control-plane URL is `--cp`, else the one you used before, else `https://console.substrat.net/api`. With several workspaces it saves your session without picking a default and tells you how to pick one. A sign-in that completed in the browser is always saved.
  - **New: `substrat doctor [dir]`** checks that this machine and project can push: Node 22 or later, wrangler installed in the project, and, on Windows, long paths turned on. It exits 1 when a check fails. **`substrat doctor --fix`** turns Windows long paths on: Windows asks you to allow it once, and the CLI reads the setting back before it says it worked. A project's `node_modules` holds files deeper than Windows' old 260-character limit, and many programs stop there until the setting is on.
  - **`npm create substrat` offers to turn Windows long paths on** when they are off: one question, then Windows' own permission prompt. Without a terminal (a coding agent) it asks nothing and prints the `doctor --fix` command instead.
  - **Ctrl+C at any CLI question stops the command** with exit code 130. It is never read as an answer, so a `push` asked whether to pin its workspace does not go on to upload.
  - **New: `substrat login --workspace <slug>`** sets the default workspace (slug or id) without asking. An unknown one still saves the session, lists your workspaces and exits non-zero.
  - **`substrat changeset` and `substrat plan` work when the project is reached through a Windows short path** (`C:\Users\ABCDEF~1\…`). They used to fail with `cannot list ../../…`, because git names the checkout by its long path.
  - File paths the CLI prints are written with forward slashes on every OS (`src/worker.ts:12`). This covers the undeclared-outbound-host report, the Node-builtin import chain `push` refuses, and `store-driver`'s refusals.

- 14c21ed: `substrat dev` runs a vertical's existing dev script and records completed local requests through the already declared trace sink (#2358). A bounded file buffer keeps the newest 256 requests within 8 MiB; each request also prints a compact line with its id, outcome and permission decision. `--no-trace` runs the script unchanged.
- 1e5a5af: Vertical-defined connectors (D-64, proposed). A vertical can define its own connector, named `<namespace>.<name>`, and ship it with `substrat push`. The platform keeps the credential, the bindings, the connector's state and the sweep schedule, and runs the provider code in the vertical's own worker through the router, so the vertical's declared `outbound` hosts bound it. vertical-host: `defineConnectors`, `declareConnectorEvents` and `runConnectorCall` under `@substrat-run/vertical-host/connectors`; `mountPlatformSurface({ connectors })` serves `/internal/connector-probe` and `/internal/connector-call`. kernel: `ConnectionContext`, `ScopedConnectionContext` and `ConnectorRefusal`, the capability a connector is handed instead of `HostAdmin`; the connector and landing passes take `sweeperFor` / `binderFor` fallbacks. contracts: `connectionProvider` accepts one dot; the declaration, call and binding schemas; `deployManifest.connectors`, `permissionRegistry.connectors` and `pushedConnectorProblems`; the wire gate admits the router on the two connector paths. control-plane-api: the vertical connector sweeper, binder, inspector and dispatch handler, and the push routes refuse a connector grant the registry does not declare or reserves. cli: `substrat.connectors` is read, validated and pushed, and a connector's standing grants join the permission registry and its digest. router: the `ConnectorCalls` entrypoint. control-plane: the `CONNECTOR_CALLS` binding and the fallbacks at every connector lookup. dashboard: an app offers the connectors its vertical declares.

### Patch Changes

- Updated dependencies [170078f]
- Updated dependencies [3225234]
- Updated dependencies [0b19237]
- Updated dependencies [1e5a5af]
  - @substrat-run/contracts@0.164.0
  - @substrat-run/control-plane-client@0.3.15
  - @substrat-run/model-view@0.6.11

## 0.49.7

### Patch Changes

- Updated dependencies [2eedfee]
  - @substrat-run/contracts@0.163.0
  - @substrat-run/control-plane-client@0.3.14
  - @substrat-run/model-view@0.6.10

## 0.49.6

### Patch Changes

- Updated dependencies [7d71f13]
  - @substrat-run/contracts@0.162.0
  - @substrat-run/control-plane-client@0.3.13
  - @substrat-run/model-view@0.6.9

## 0.49.5

### Patch Changes

- Updated dependencies [7d34c2c]
- Updated dependencies [8bb7be5]
- Updated dependencies [81a07aa]
- Updated dependencies [14ce171]
  - @substrat-run/contracts@0.161.0
  - @substrat-run/control-plane-client@0.3.12
  - @substrat-run/model-view@0.6.8

## 0.49.4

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
  - @substrat-run/control-plane-client@0.3.11
  - @substrat-run/model-view@0.6.7

## 0.49.3

### Patch Changes

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0
  - @substrat-run/control-plane-client@0.3.10
  - @substrat-run/model-view@0.6.6

## 0.49.2

### Patch Changes

- @substrat-run/contracts@0.158.0
- @substrat-run/control-plane-client@0.3.9
- @substrat-run/model-view@0.6.5

## 0.49.1

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0
  - @substrat-run/control-plane-client@0.3.8
  - @substrat-run/model-view@0.6.4

## 0.49.0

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

- 1344288: Carry each loaded module's permission and owner-grant declarations in the deploy manifest. At publish, the control plane derives the registry's key rows from those declarations and refuses disagreements in keys, descriptions, declaring modules or holder marks (#2446, step 1). Module owner grants are checked against reserved keys too.

  The field is optional so manifests from older CLIs remain accepted without this consistency check. The declarations are supplied by the builder. A later step will verify known engine manifests; third-party modules remain author-asserted.

- 49c70bd: Refuse Worker entries with transitive static or dynamic Node builtin imports before push, preview, or `push --check` when their compatibility flags do not allow them. Show the import path and a remedy.

### Patch Changes

- Updated dependencies [c5052f9]
- Updated dependencies [1344288]
  - @substrat-run/contracts@0.156.0
  - @substrat-run/control-plane-client@0.3.7
  - @substrat-run/model-view@0.6.3

## 0.48.1

### Patch Changes

- 6933146: A vertical can now declare how a provider's connections land in it: `connections: [{ provider, operation, permission, options? }]` in a module manifest. The declaration is part of the permission registry, so `PERMISSIONS.md` renders it and the permission digest moves with it. On each connector pass the platform grants every live connection of the provider the declared key on each primary, active install, and binds it through the connector's own checked bind. It writes only what is missing or different. Connections created by Connect, a connect link or the dashboard door now land with no operator step.

  A connector sweep's row now reports what happened instead of `ok` whenever the sweeper returned: `skipped` when the connection has no binding, and `failed`, naming each scope, when a scope could not be landed in or a declared landing could not be granted or bound.

  Fortnox sweeps open the bound company's own connection. A Fortnox binding records the connection's `externalAccountRef`, so a bureau with several companies connected to one vertical no longer fails every company's sweep with "multiple live 'fortnox' connections". The probe and credential summary open the named company too.

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
  - @substrat-run/contracts@0.155.0
  - @substrat-run/control-plane-client@0.3.6
  - @substrat-run/model-view@0.6.2

## 0.48.0

### Minor Changes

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

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0
  - @substrat-run/control-plane-client@0.3.5
  - @substrat-run/model-view@0.6.1

## 0.47.2

### Patch Changes

- 17e7841: `substrat plan` reads the system-held roles of a `PERMISSIONS.md` apart from the roles a person can be given. A file with a system-held role no longer reports `role Role added — widening`, and compared with itself it is no change. A system-held role added or gaining a key is a flagged widening at minor, and losing one is a flagged narrowing, as for a person's role. A key that moves from a system-held role to a person's role is that role's flagged widening. A sub-section it does not know, under any section, is judged as breaking when it changes, instead of being read as more rows of that section's table. Its permission table and its transition checks name a system-held role among the holders of a key.
- Updated dependencies [17e7841]
  - @substrat-run/model-view@0.6.0
  - @substrat-run/contracts@0.153.0
  - @substrat-run/control-plane-client@0.3.4

## 0.47.1

### Patch Changes

- 482e9b7: `substrat plan` reads whether each permission key is reserved to a system principal (the registry column `lint:permissions` writes once a manifest declares `holder: 'system'`). A key that stops being reserved is a flagged widening at minor and one that becomes reserved is a flagged narrowing, as a role gaining or losing a key is. A `PERMISSIONS.md` without the column reads as nothing reserved. Its permission table shows a key whose reservation changed, marked on the side where it is reserved, and gives no rows for a registry it cannot read.
- Updated dependencies [482e9b7]
- Updated dependencies [482e9b7]
  - @substrat-run/model-view@0.5.0
  - @substrat-run/contracts@0.152.0
  - @substrat-run/control-plane-client@0.3.3

## 0.47.0

### Minor Changes

- 4efc88d: `PERMISSIONS.md` names the key each operation checks. A new Operations section lists every registered operation with the key it declares, and what that check narrows to: the scope, one record (id from an input field, or resolved in the handler), a whole ref, or a walk over rows. An operation whose handler checks a key with nothing declared is listed as "checked in code, not declared", never given a guessed key. To make this readable, the bound operations a module registers now carry the check each operation declares (`operationChecksOf` in `@substrat-run/contracts`, read the same way as the concurrency map), and the host itself ignores it. `substrat changeset` and `lint:changeset-bump` read the section: an operation moved to another key, narrowed differently, added or removed is a permission change, at least minor and listed for review. `substrat plan` shows each lifecycle transition with the key its operation checks and the roles and per-record grant shapes holding it. `@substrat-run/model-view`'s `parsePermissions` returns the section as `operations`.
- 55c961b: `substrat plan [dir]` shows the concept delta a design gate approves, computed from `model.json`, `openapi.json` and `PERMISSIONS.md` against the merge-base: the entities added, changed and removed with the model as a Mermaid diagram before and after, lifecycle changes with the operation that triggers each transition, the permission-diff table (key, description, roles before and after), the spec-version impact from the same classifier `substrat changeset` uses, and the decisions-log entry approving it would write. `--json` prints the delta for an agent. Nothing is written until a person approves: `substrat plan --approve <digest> --by <name> --why <reason>` appends the entry to the Decisions log of `spec/concept.md` and re-syncs it, and refuses a digest that no longer matches the delta, so an approval records what was shown. `@substrat-run/model-view` exports `entityDiagram` and `lifecycleDiagram`, the renderers behind the concept document's generated regions. The scaffold's playbook shows the concept delta at its design gate for a change to an existing model.

### Patch Changes

- a667881: A Python store-driver release may carry `python_modules/<path>` beside its one `driver_` package. The upload sends those as Data modules, and the release sha256 covers them. The source commit vouches for the driver package and the pyproject/lock it was installed from; `python_modules/` is install output, so `substrat store-driver upload` does not hold it to the commit, skips the two markers `pywrangler sync` writes there, and says the sha256 alone vouches for those bytes. The workers runtime SDK stays out of the bundle: the script imports it from the runtime the upload selects.
- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [55c961b]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
  - @substrat-run/contracts@0.151.0
  - @substrat-run/model-view@0.4.0
  - @substrat-run/control-plane-client@0.3.2

## 0.46.0

### Minor Changes

- 2ce6611: `substrat changeset` writes a changeset whose bump is computed from what changed in the vertical's `model.json`, `openapi.json` and `PERMISSIONS.md`: removed or narrowed → major, added → minor, docs only → patch, and any permission change at least minor and listed for review. `substrat changeset --check` refuses a changeset that declares less than that, and `--json` prints the classification.
- 08ada82: `spec/concept.md` keeps its roles, entity model and processes true to the code. Three regions between `<!-- substrat:roles -->`, `<!-- substrat:entities -->` and `<!-- substrat:processes -->` markers are rendered from `PERMISSIONS.md` and `model.json`: a roles and permissions table, a Mermaid `erDiagram`, and a `stateDiagram-v2` per declared lifecycle. `substrat concept sync [dir]` rewrites them (the same input gives byte-identical output; `--check` writes nothing and exits 1 when the file is stale), and `@substrat-run/model-view` exports the pure `syncConcept` behind it. A new project ships a `spec/concept.md` with the markers and a decisions-log section, and its playbook tells the agent to sync after every model or permission change and to write the decisions-log entry itself.

### Patch Changes

- Updated dependencies [08ada82]
- Updated dependencies [52cc41f]
- Updated dependencies [9024575]
- Updated dependencies [5f77e74]
  - @substrat-run/model-view@0.3.0
  - @substrat-run/contracts@0.150.0
  - @substrat-run/control-plane-client@0.3.1

## 0.45.0

### Minor Changes

- 1df1b93: The promote review now shows what each migration declares it may lose. `substrat push` carries a migration's `moves` and `discards` beside its SQL, the control plane stores them with the version, and the dashboard's promote dialog, the console and `substrat promote` list every move as source → target and every discard with its reason, quoted as the author wrote it. A promote that discards data says how many places before anything else. Everything the review shows from the version (reasons, table and column names, migration ids and their SQL) is plain text with every control, format and bidirectional character made visible as `<U+XXXX>`, so nothing a vertical wrote can drive a terminal or reorder what is read; a long or many-line reason is cut behind "show all", and the count says "at least" when the list is cut. A migration whose SQL is unchanged but whose declarations were edited after it shipped is listed apart as a declarations edit. Declarations join the version's migration digest only when a migration has any, so a version without them keeps the digest it had; adding, removing or rewording one asks for the migration acknowledgement at promote. They still do not change the digest a scope journals for the migration's SQL. A version pushed before this, or a migration declaring nothing, shows none. A discard whose reason is empty once whitespace and invisible characters are removed is refused at the push boundary and by the kernel's data-loss fence alike (the fence used to accept a reason of only zero-width characters), a declaration naming `__proto__` is refused at the push and by the fence (`constructor` and `prototype` stay ordinary table names), a migration id or `version` is shown on one line with a newline or tab in it made visible too, and the CLI leaves the migrations off a push whose declarations it cannot carry, saying why, rather than failing the push.

  The promote dialog, the docs and `substrat promote` no longer say a change to SQL migrations alone goes unrefused: since CLI 0.38.0 the registry refuses it, and only between two versions pushed by an older CLI does the dialog ask on its own.

- 6c1e359: `substrat push` now checks your migrations for data loss before it uploads. It replays them, in the order a scope applies them, against an in-memory scope where every table holds a row and every column a value, through the data-loss fence in your own `@substrat-run/kernel`. A migration that would lose rows or values without declaring it (`moves` / `discards`) refuses the push with the fence's message, instead of failing every populated scope closed at promote. `substrat push --check` runs the same check. Each declared move and discard is printed with its reason, and the push's summary line says how the check went.

  The check needs `node:sqlite` (Node 22.13 or later). It builds the platform's `_substrat_*` tables from your `@substrat-run/adapter-sqlite` when one is installed. The replay runs in a process of its own, with an empty environment, and stops a migration that runs longer than 30 seconds. When it cannot run (no SQLite, a kernel without the replay, a migration whose SQL cannot run on made-up values, or one that does not finish in time), the push goes ahead and prints `data-loss check: SKIPPED` or `INCOMPLETE`, including how many migrations went unchecked. The fence still refuses at promote. To make those outcomes refuse the push too, pass `--require-data-loss-check` or set `SUBSTRAT_REQUIRE_DATA_LOSS_CHECK` to `1`, `true` or `yes`.

  The data-loss fence now also refuses a migration that runs `ATTACH` or `DETACH`, before anything runs, on both adapters: a Durable Object refuses both, and an attached database is a file outside the scope. The replay fills a `BLOB` column with a blob, so a `STRICT` table replays too. The kernel exports `replayMigrations` and `MIGRATION_REPLAY_API`, the replay `pnpm lint:migration-fence` already ran, now in one place.

- 9ae6644: The code that backs a scope store is now called its **driver** (K-53), where it was its kind. This is a clean break with no alias. No driver has been registered yet, so no push could declare a scope store and no store script was ever uploaded. Nothing deployed depends on the old names.

  - **Declaration:** `runtimeNeeds.scopeStores: [{ binding, driver }]`. A declaration that still spells `kind` is refused with `scopeStores[].kind was renamed driver`, by the manifest parser and so by `substrat push`. A scope dump's `stores[].driver` is the same: a dump store that still spells `kind` is refused with the rename named, and a dump with no stores loads unchanged.
  - **Contracts:** `storeKindId` → `storeDriverId`, `STORE_KINDS` → `STORE_DRIVERS`, `STORE_KIND_ID` → `STORE_DRIVER_ID`, `storeKindRegistration` → `storeDriverRegistration` (its field `kind` → `driver`), `StoreKindRelease*` → `StoreDriverRelease*`, `storeKindReleaseDigest` → `storeDriverReleaseDigest`. The admin actions are `uploadStoreDriverRelease`, `rollOutStoreDriver` and `rollBackStoreDriver`. The three old names stay readable as `HISTORIC_ADMIN_ACTIONS`, so an existing log still parses, and no host writes them.
  - **Kernel and adapters:** the `HostAdmin` methods are `recordStoreDriverRelease`, `getStoreDriverRelease`, `storeDriverState`, `storeDriverDeclarations`, `holdStoreDriver`, `releaseStoreDriverHold`, `beginStoreDriverRollout` and `finishStoreDriverRollout`, and each takes `driver`. `ScopeStoreRunner.kind` is `driver`, and the host option `scopeStores.kinds` is `scopeStores.drivers`. The directory tables are `store_driver_releases`, `store_driver_rollouts`, `store_driver_current` and `store_driver_holds`, keyed by `driver`, and `vertical_scope_stores.kind` is `driver`. A directory built before the rename is moved onto these names on its next start, rows kept. A directory that ran the older code again (a rollback) holds both names: the start drops the name that holds no rows, and the one holding rows ends under the new name. When both hold rows, both are left as they are, and the start logs a line naming the tables and the remedy: restore a directory dump taken before the older code ran again, or export the `store_kind_*` rows, carry over any still wanted, and drop the `store_kind_*` tables by hand. Until then a directory dump of it is refused at restore. A directory restore maps an older dump's names the same way, leaves out an empty duplicate, and refuses a dump in which both names hold rows.
  - **Control plane:** the routes are `/store-drivers/:driver`, `/store-drivers/:driver/releases`, `/store-drivers/:driver/rollouts` and `/store-drivers/:driver/rollback`. The builder client's methods are `getStoreDriver`, `uploadStoreDriverRelease`, `rollOutStoreDriver` and `rollBackStoreDriver`.
  - **CLI:** `substrat store-kind … --kind <kind>` is now `substrat store-driver … --driver <driver>`. The old command and the old flag each exit naming the new one.
  - **Release bundles:** a release bundle's package is `driver_<name>/` instead of `kind_<name>/`. The store entry's import placeholder is `__SUBSTRAT_STORE_DRIVER__`.

  What did not change: a store script is still `substrat-store-<driver>-<vertical>`, with the driver id in the same position and the same `[a-z0-9]+` grammar, and its canary script is still `substrat-store-<driver>--canary`. Release bytes are still stored under `<driver>/<sha256>`. Both strings keep the shape they had, because the driver id is the value the kind id was. `tenantStores: [{ binding, kind: 'relational' | 'blob' }]` is a different concept, and it keeps its `kind`.

### Patch Changes

- 98f09fe: A scope now checks, before it applies a pending migration, that the migrations its deployed code registers are the ones the platform stores for that version. The control plane derives one digest from the version's stored migrations and injects it into both uploads (the push and every serving upload) as the `SUBSTRAT_MIGRATIONS_DIGEST` binding. `migrationSetDigest` in `@substrat-run/kernel` computes it over the authored migrations, and both adapters run it over the authored steps the host registers. Kernel-derived migrations (`search/…`, `state/…`, `list/…`, named as such by `isDerivedMigrationVersion`) are left out on both sides, because whether a stored set carries them depends on the CLI that pushed it. Both sides decide by version name, so an authored migration versioned under one of those prefixes is not compared at apply either; the journal still holds it once applied. The pure host takes the same digest as its `migrationsDigest` option.

  **Behaviour change:** a mismatch means the build that is deployed registers other migrations than its push declared. The scope then applies nothing and fails closed through the existing `migration failed for <module>@<version> — scope fails closed:` record. The record names both digests and the registered migrations (up to 20, then a count). The fix is to push again from the build that is deployed.

  What is not checked: a scope with nothing pending, which never computes the digest; a version whose migrations the platform does not hold (`unheld:<id>`), which gets no binding; a script uploaded before this change, which gets the binding at its next serving upload; and a vertical on an adapter release from before this change. This is an integrity check that runs inside the deployed adapter, not an isolation boundary.

  `substrat push` now treats a module declaring `entityStates` the way it treats one declaring `searchables` or `lists`: without a resolvable `moduleMigrations` in the vertical's kernel, it carries no migrations rather than an incomplete set.

- b190e40: A Microsoft 365 connection can read and write files in one Teams channel's folder of the tenant's SharePoint site (#2101).

  `@substrat-run/connector-microsoft365`: `bindMicrosoft365Scope` binds a scope to one folder, named by its drive path under the site's default document library and held by its item id from then on. A vertical writes by emitting `microsoft365.channel-files-requested` (`microsoft365FilesRequested`: a `directory` under the folder, up to 20 `files` by attachment id with each attachment's `size`, and a required `conflict` of `replace`, `rename` or `fail`). Files are at most 50 MB each and 100 MB per event, checked on the declared sizes before any byte is read (a declaration that is not the attachment's own size is refused once that attachment is read, since the platform hands over its bytes whole), and an attachment may be named once. The dispatch uploads the files one at a time, in one request up to 4 MB and by upload session above, and keeps a ledger keyed on the event id. A redelivery takes an existing file as its own only when this app wrote it and its size and QuickXorHash are the bytes being sent. A `rename` conflict uses a suffix derived from the event, never one Graph picks. `sweepMicrosoft365Files` follows the library's change feed a page at a time, saving where the next page starts after each landed page and stopping at a page budget per call (`SYNC_PAGES_PER_CALL`); a folder newly inside has its children read a page at a time under the same budget. A held item the feed does not account for (one a full pass never presents, or one a page shows somewhere it cannot place) is looked up in the drive on its own before anything lands for it, under its own budget (`SYNC_VERIFY_PER_CALL`). An item is deleted only on an answer about that item: its own deleted facet in the feed, or its own lookup finding nothing; never on a folder above it or a re-read's silence. A transient lookup error stops the pass with nothing deleted; a refusal that will not pass by itself (400, 403, an enclosing folder that cannot be read) keeps the item held, lets the pass finish, and is counted in `lastSync.unplaced`. It is asked again only on a later full pass or when the feed mentions it again, at most `MAX_UNPLACED_ATTEMPTS` times; after that it stays held as last seen, never deleted, until the scope is bound again, which clears the refusals and starts a full pass. A folder's own answer lands even while it still holds such items, which stay held. It lands each change in the folder through the binding's operation as the connection (`microsoft365ChannelChange`: `upsert`, `content` and `delete`), at least once and keyed by item id, with file contents uploaded as attachments on the entity the operation names. A path outside the folder is refused before Graph is called. Items outside the folder are never stored or logged. A deleted folder makes the binding refuse rather than fall back to the library root, and an unbind or re-bind during a pass is never written over. `registerMicrosoft365FilesConnector` and `declareMicrosoft365FilesConnector` register the dispatch on a host that runs it, or for routing only on one that does not.

  `@substrat-run/control-plane-api`: the connection bindings route takes a `folder` for a Microsoft 365 connection, and only for one. `@substrat-run/contracts`: the binding audit entry carries it. `@substrat-run/control-plane-client`: `ConnectionScopeBindingInput` gains an optional `folder`. `@substrat-run/cli`: `substrat connection bind` takes `--folder`.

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
  - @substrat-run/control-plane-client@0.3.0
  - @substrat-run/model-view@0.2.53

## 0.44.0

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
  - @substrat-run/control-plane-client@0.2.0
  - @substrat-run/model-view@0.2.52

## 0.43.0

### Minor Changes

- cb957bc: A vertical can declare `scopeStores`: one platform-run object per scope, a binding plus a kind. The only kind is `graph`, and it has no default. A hosted upload carries no store binding: the vertical's calls go through the platform. A binding already used by another store is refused, and so is `ATTACHMENTS`. A kind with no registration is refused by the push and again by the control plane. No kind is registered yet, so declaring a scope store does not deploy one.

### Patch Changes

- 7a1ab65: An app that keeps no owner of record (no `resolveOwner` hook) now receives what each new version declares on its existing installs. Until now its reconcile answered 501, so an install provisioned before a version that adds a peer, a schedule or a connection grant never received it, and a peer's calls stayed refused.

  The platform's reconcile and `substrat scope provision` now ask for the ownerless reconcile (`ownerless: 'seat'`). The vertical seats only the tuples its running version declares: schedule grants, peer permissions, and the connection grants the platform delivers. It also re-applies the switches the platform recorded off. It changes nothing else. It writes no owner, leaves roles, entitlements, identity links and sealing keys as they are, and reconciles no entity-grant shapes. It answers `owner: null`. `substrat scope provision` then says the owner was not re-sourced, and that a locked-out owner is not repaired by it. An app that keeps an owner of record but has none for the install still answers 409, and is retried until the record exists. An entitlements delivery does not ask for the ownerless reconcile and is refused as before. `adapter-cloudflare` adds `seatScopeLocal`, which only seats a scope already provisioned for that tenant.

  The console's "Re-run provisioning" says the same when no owner was re-sourced. The "What this app calls" panel now names the second reason a target can grant an app nothing: its install predates the version that declares the app as a peer.

- 8ff761c: The control plane now refuses a vertical's own durable-object binding that takes a per-tenant or scope store's name, as the push already did. Both use `storeNamesOfBindings`. A scope store's error envelope is read only with a status from 400 to 599, and a `StoreError` carries the store's body to a client only for a 4xx whose JSON is at most 1 KiB (`STORE_BODY_MAX_BYTES`). Both adapters start and stop scope-store runners through `scopeStoreLifecycleOf`. A retried start no longer starts a runner twice. `close` waits for a start in flight, so no runner starts after it, and then calls `stop` on every runner even when one throws, reporting several failures as an `AggregateError`. An own durable-object binding is also compared with the injected per-tenant and scope runtime names, as every static binding is.
- 873d117: A restore or an import that carries scope stores is refused before any write when the destination scope runs a vertical other than the one the host is pinned to, or when a store in the dump names no kind. Before, the pin was checked only after the scope's tables had been replaced or the scope created, and a store with no kind skipped the kind check. A Cloudflare host with no control plane now exports, imports and wipes a scope's stores under the vertical it was given. Before, each of these refused because it read a directory the host does not have. None of the three is refused on a scope that is not active: a reap backs up and wipes an archived scope, and a snapshot or a full pull may copy a suspended one. `substrat scope pull` writes a pull that carries scope stores as the `.dump.json`, so restoring it restores the stores too, and removes a `.sqlite` an earlier pull of the same scope left. A `.sqlite` file holds only the scope's tables.
- b854efd: `substrat scope restore` of a `.dump.json` sends the dump's scope stores back, and a full pull keeps a dump's `stores` where the host has them. A masked pull sends an empty store list, because those tables cannot be pseudonymized. A restore body that omits `stores` leaves the live stores untouched.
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
  - @substrat-run/contracts@0.147.0
  - @substrat-run/boundary-lint@0.8.0
  - @substrat-run/control-plane-client@0.1.12
  - @substrat-run/model-view@0.2.51

## 0.42.0

### Minor Changes

- dc1f14c: `substrat push`, `preview` and `push --check` now warn when the code names a host that `substrat.outbound` does not declare (#2193).

  The egress worker refuses an undeclared host with `403 outbound refused`, which reads like an upstream error, and nothing checked harness code against the declaration before. The CLI now reads the worker entry and the modules it imports for `https://host` literals and `new URL('https://…')`, compares each with `substrat.outbound` using the same matcher the egress worker enforces with, and prints the file, the line and the exact `"outbound": […]` line to add. `--strict` turns the warning into an error, for CI. A declared host no literal names is a `note:` and never a failure. The scan is best effort: a host built at runtime or read from configuration is not found, and the message says so.

- 56b0af0: A per-tenant store declared in `tenantStores` may say `kind: 'blob'`. `blobStores` stays accepted as the older spelling of the same declaration, and a binding named in both is refused, because both would be bound as `<BINDING>__<tenant>` on the serving script. A push still sends blobs in the manifest's `blobStores` and relational stores in `tenantStores`, so a control plane from before this change parses the same document it parses today.

### Patch Changes

- Updated dependencies [381f120]
- Updated dependencies [a55d75e]
- Updated dependencies [56b0af0]
- Updated dependencies [2d6078b]
  - @substrat-run/contracts@0.146.0
  - @substrat-run/boundary-lint@0.7.1
  - @substrat-run/control-plane-client@0.1.11
  - @substrat-run/model-view@0.2.50

## 0.41.5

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
  - @substrat-run/control-plane-client@0.1.10
  - @substrat-run/model-view@0.2.49

## 0.41.4

### Patch Changes

- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
  - @substrat-run/contracts@0.144.0
  - @substrat-run/control-plane-client@0.1.9
  - @substrat-run/model-view@0.2.48

## 0.41.3

### Patch Changes

- Updated dependencies [e55e06c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [e55e06c]
- Updated dependencies [dfb653b]
- Updated dependencies [88a4380]
- Updated dependencies [6c44d57]
- Updated dependencies [9454e61]
  - @substrat-run/contracts@0.143.0
  - @substrat-run/boundary-lint@0.7.0
  - @substrat-run/control-plane-client@0.1.8
  - @substrat-run/model-view@0.2.47

## 0.41.2

### Patch Changes

- Updated dependencies [6a81de3]
- Updated dependencies [6a00cfc]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0
  - @substrat-run/control-plane-client@0.1.7
  - @substrat-run/model-view@0.2.46

## 0.41.1

### Patch Changes

- 6a05977: Track per-script scope copies in a directory ledger before any are written, through confirmed carries, adopts and rebinds; retry fenced cleanup, and drain recorded copies during reap. Coordinate subject redaction across recorded copies before destroying its key. A copy move whose request died is settled by the scheduled sweep once its lease runs out, so it no longer blocks erasure or reap. A destination restore carries the move's lease and refuses itself once it has run out. After a confirmed adopt-serving or cross-lineage rebind, the copy left in the old script is deleted by the sweep, under the same fence as a carry's source; take a snapshot first to keep a way back.
- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
- Updated dependencies [d4fc0fc]
  - @substrat-run/contracts@0.141.0
  - @substrat-run/boundary-lint@0.6.2
  - @substrat-run/control-plane-client@0.1.6
  - @substrat-run/model-view@0.2.45

## 0.41.0

### Minor Changes

- 13a2067: A key dropped from a declared entity-grant shape can now be taken back from the people who already hold it (#2082). Until now the reconcile only added keys: a key removed from a bootstrap shape stayed with every existing holder, while `PERMISSIONS.md` showed the shape without it.

  - To take a key back, list it in the shape's `retired` in `ENTITY_GRANTS`, for example `{ entityType: 'employee', permissions: [...], bootstrap: true, retired: ['expense:submit'] }`. At the next reconcile, every person holding the shape on an entity of that type has that key's row there tombstoned (K-21, never deleted). It runs once per scope, in the reconcile's existing bounded passes and transactions, and each person it touches gets one kernel-authored `entity.grants-retired` event on the entity: `{ entity, principal, removed }`. `HostAdmin.reconcileEntityGrantShapes` now returns `{ toppedUp, retired }`.
  - **One tuple is one authority.** A direct `ctx.grant` of the same key to the same person on the same entity is the same row, so it is taken back too. The key held any other way stays: through a role, a grant on a parent, a grant on another entity, or by someone who is not a holder of the shape.
  - **Putting a key back reaches only new holders.** After a retirement, a key returned to `permissions` reaches only people given the shape from then on. The top-up never grants a tombstoned key again, and a retirement leaves a tombstone. Returning the key does end that retirement, so a later release can retire it again.
  - `retired` is allowed only on a bootstrap shape, never for a key the shape still grants, and never twice. Both `definePermissions`' registry and the push refuse anything else. It appears in the pushed permission registry, so declaring it moves that vertical's permission digest and needs a promote acknowledgement. A vertical that retires nothing keeps its digest.
  - The promote diff (dashboard, console and `substrat promote`) shows each retired key as "existing holders lose K, including any direct grant of K on the same entity". It shows a key dropped without retiring it as "existing holders keep K". `PERMISSIONS.md` §4 gains a column for retired keys, only in a vertical that declares one.

- 100b47c: A vertical can declare where its scope lifecycle is held: `"lifecycle": "router"` in package.json's `substrat` block. A vertical built on `@substrat-run/vertical-host` leaves it out and keeps receiving each scope's lifecycle at `/internal/lifecycle`. A deployment that serves its own `/internal/*` surface and does no work a request did not start declares `router`: the router's refusal of a held scope's requests is then the whole hold, and the platform delivers that vertical's scopes no lifecycle and does not ask them for a tenant record.

  `substrat push` carries the field in the deploy manifest (`lifecycleHold` in contracts), the control plane stores it on the vertical's registry row beside `sendsEmail` and refreshes it on every push, and the lifecycle delivery's targets leave those scopes out. The auth-server declares it. Before this, every lifecycle delivery to it answered 501, and since the heal began asking every served scope for its tenant record, each pass wrote an ops failure for each of its scopes.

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
  - @substrat-run/control-plane-client@0.1.5
  - @substrat-run/model-view@0.2.44

## 0.40.3

### Patch Changes

- Updated dependencies [2a505df]
- Updated dependencies [ec25a00]
- Updated dependencies [4a14c92]
- Updated dependencies [48bf765]
  - @substrat-run/contracts@0.139.0
  - @substrat-run/control-plane-client@0.1.4
  - @substrat-run/model-view@0.2.43

## 0.40.2

### Patch Changes

- Updated dependencies [d08b9b1]
- Updated dependencies [f33b1c3]
- Updated dependencies [bc6cc57]
- Updated dependencies [921dfa3]
  - @substrat-run/contracts@0.138.0
  - @substrat-run/control-plane-client@0.1.3
  - @substrat-run/model-view@0.2.42

## 0.40.1

### Patch Changes

- Updated dependencies [7559e1a]
- Updated dependencies [21055d5]
- Updated dependencies [1c411fc]
- Updated dependencies [fcb587d]
  - @substrat-run/contracts@0.137.0
  - @substrat-run/control-plane-client@0.1.2
  - @substrat-run/model-view@0.2.41

## 0.40.0

### Minor Changes

- fb1f624: Attachments work on a hosted vertical with nothing to wire. When any module declares `attachmentTargets`, `substrat push` now declares the attachment blob store itself (`ATTACHMENT_BLOB_BINDING`, `ATTACHMENTS`), so the platform mints and binds a bucket for every installed tenant; and `CloudflareScopeHost` resolves the bucket for the tenant it is serving on its own, with `attachmentBuckets` left only as an override. Before this, no deployed vertical could upload an attachment. Re-push a vertical that declares attachment targets to get its buckets.

  The push refuses `ATTACHMENTS` declared as a per-tenant relational store, or taken by one of the vertical's own bindings. `blobStoreBindingName` and `tenantStoreBindingName` now refuse a tenant id that is not a ULID, so no id can spell another tenant's binding.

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

- 4eb961d: `npx @substrat-run/cli` installs again. `@substrat-run/control-plane-client@0.1.0` was published with a `workspace:` dependency that npm cannot resolve, so installing the CLI failed with `EUNSUPPORTEDPROTOCOL`. This release republishes the client with a resolvable manifest, and the CLI now requires that version.
- Updated dependencies [fb1f624]
- Updated dependencies [4964eb8]
- Updated dependencies [33b2d44]
- Updated dependencies [4eb961d]
- Updated dependencies [b9b3b82]
- Updated dependencies [3ed9e9d]
- Updated dependencies [cdf32ab]
- Updated dependencies [7a28aea]
- Updated dependencies [7418e7e]
- Updated dependencies [18069f9]
- Updated dependencies [01bf5d4]
  - @substrat-run/contracts@0.136.0
  - @substrat-run/control-plane-client@0.1.1
  - @substrat-run/model-view@0.2.40

## 0.39.0

### Minor Changes

- 04f105e: The control-plane client is its own Apache-2.0 package, and the CLI talks to the plane through it (part of #971).

  `@substrat-run/control-plane-client` holds the transport (credential selection, the problem-document reader, `ControlPlaneError`) and `ControlPlaneClient`, reaching nothing but `fetch` and `@substrat-run/contracts`. `@substrat-run/control-plane-api` re-exports it from both entries, so every existing import keeps working; the CLI depends on the client rather than on the AGPL server package. The transport gains an optional `headers` option, `ControlPlaneError` carries the raw `body`, `statusText` and response `headers` of a refusal (and the error `fetch` threw as its `cause`), a raw `request()` hands back the `Response`, and `fetch` is resolved at call time; `ControlPlaneBuilderClient` adds typed methods for the routes the CLI calls. Nothing a deployed caller sends or reads changes, and the CLI prints the same requests and the same messages as before.

- 183052b: `substrat push` (and `push --check`, and `preview create`) now refuses a vertical whose modules declare `schedules` but whose worker exports and binds no `defineScopeSweeperDO` class. A schedule an engine declares counts too. Without a sweeper the deploy succeeds and the schedules never fire on a hosted deploy. The refusal prints the wiring. `--allow-unswept-schedules` pushes anyway for a sweeper wired in a shape the check does not follow.

### Patch Changes

- Updated dependencies [1dca2da]
- Updated dependencies [04f105e]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/contracts@0.135.0
  - @substrat-run/control-plane-client@0.1.0
  - @substrat-run/model-view@0.2.39

## 0.38.2

### Patch Changes

- Updated dependencies [4347933]
- Updated dependencies [4347933]
  - @substrat-run/contracts@0.134.0
  - @substrat-run/model-view@0.2.38

## 0.38.1

### Patch Changes

- Updated dependencies [a08c42e]
  - @substrat-run/contracts@0.133.0
  - @substrat-run/model-view@0.2.37

## 0.38.0

### Minor Changes

- f23b001: Include ordered SQL migrations, their owning modules and versions, and Durable Object classes in the migration digest sent with each push. SQL edits and derived search or list indexes now trigger the migration acknowledgement on promotion, including when the SQL list is too large to carry in the manifest. On an older kernel that cannot derive index SQL, changes to the index declarations still move the digest.

  The digest format changes for every vertical. The first push with this CLI will therefore require a one-time migration acknowledgement on promotion even if its SQL has not changed.

### Patch Changes

- 9e68306: Scope restore now sends the backup's original tenant, scope, and capture time when available. JSON dumps retain their metadata, and SQLite backups use the IDs in their standard filenames. Restores from files without origin IDs explicitly report that they use the target as a fallback.
  - @substrat-run/contracts@0.132.0
  - @substrat-run/model-view@0.2.35

## 0.37.6

### Patch Changes

- Updated dependencies [012b2c8]
  - @substrat-run/contracts@0.131.0
  - @substrat-run/model-view@0.2.34

## 0.37.5

### Patch Changes

- a10ef67: A preview create no longer wipes another create for the same tag that is still forking (#1920). A second create that finds the tag's preview still `provisioning` now answers 409, says when the tag frees itself, and says that `refresh` (`substrat preview create --refresh`) replaces it now, stopping a create that is still running. A create that failed tries to mark its own leftover on the way out, so the retry after it normally re-forks at once as before. A leftover nobody marked — from a create that died without answering, or one whose mark itself failed — is reaped once it is 15 minutes old. `refresh` still replaces whatever is there. `substrat preview create`, when a retried create gets that 409, adds that the earlier attempt most likely died and that `--refresh` reclaims the tag now.
  - @substrat-run/contracts@0.130.1
  - @substrat-run/model-view@0.2.33

## 0.37.4

### Patch Changes

- b53ecff: The vertical host can now record which of an operation's declared output fields each response actually carried, the observed half of field coverage. It is off by default and nothing turns it on yet, so a request costs and returns exactly what it did before. When the platform arms it, each mounted operation's response is checked against the field names its `output` declares: top-level fields only, the first entry of a list or paged read, at most 200 names. The result is written to the invocation record and its log line as `outputFields: { present, empty, absent }`. A field that comes back `null` counts as `empty` rather than as returned, so a column that is always null does not look used. Only declared field names are recorded. A value never is, and neither is a response key the declaration does not name.

  Known gap: calls through the MCP endpoint are not walked yet, so a field that only an MCP client reads looks unread.

  A declared environment variable can no longer use a name starting with `SUBSTRAT_`. That namespace is the platform's, and a key there could have switched on a platform setting from a vertical's own settings form. The deploy check already refused the prefix for bindings.

- c5fe76f: `substrat preview create` (and `delete` / `ls`) now retries a transient platform fault — a 502, 503 or 504, or a network error (delete and list only) — up to two more times (a create only once the first attempt is known to be over: a 503, or Cloudflare's redacted-fault 502/504 — never a bare gateway timeout, which could still be forking), waiting 1s then 3s, before failing. Each retry prints one line saying what failed — the status and the Cloudflare reference when the response carried them (a 503 may carry no reference, and a network error has neither status nor reference) — so the fault stays visible in a CI log. Any other status, including every 4xx, fails at once as before. The create is safe to repeat: the control plane converges on the tag, rebinding the same preview or re-forking one that died half-built. If all three attempts fail, the error is the same infrastructure-fault message as before.
- Updated dependencies [b53ecff]
- Updated dependencies [8236531]
  - @substrat-run/contracts@0.130.0
  - @substrat-run/model-view@0.2.32

## 0.37.3

### Patch Changes

- b213bfc: A directory restore now builds the directory's `_substrat_*` tables from the running code's own schema and takes only the rows from the dump (#1898), as a scope restore has since #1883. Before, it replayed the dump's `CREATE TABLE` for these tables too, and the directory holds `_substrat_tenant_tuples` and `_substrat_roles`, which every tenant-level permission check reads. A dump declaring their columns `COLLATE NOCASE` made a tenant-level grant or role match without case. The rules are the scope restore's: a column the dump lacks takes the default; a column this code does not know is kept as a plain untyped column, lowercased, with its values; a column named for SQLite's rowid is refused; a `_substrat_*` table this code does not build is refused, naming every such table. The schema pass runs inside the restore's transaction, before any row goes in, so a refused dump leaves the directory as it was. A dump taken before the schedule switch's record existed gets that record backfilled from its own admin log inside the same transaction, so a backfill that fails rolls the restore back instead of committing it without the record.

  A table a restore replays may no longer declare a foreign key to a `_substrat*` table (case-folded, whatever the quoting, with or without comments between `REFERENCES` and the name). With foreign keys enforced, the kernel's own writes to that spine table (a revoke, a restore's re-point) could otherwise fail on the vertical's rows. Every dump check refuses it: the scope and directory restores on both adapters, and `substrat scope pull` / `restore`. The same rule holds a module's own SQL: `ctx.sql` refuses such a statement as a `forbidden` `spine_write`, and so does every migration a scope applies, which then fails the scope closed with the migration recorded as the failure.

  The SQL scanner the spine guard reads statements with, and the spine prefix, now live in `@substrat-run/contracts` (`tokenizeSql`, `SPINE_PREFIX`, `namesSpineTable`, `referencedTables`, `referencedTablesIn`), so the guard, the dump checks and the CLI's foreign-key ordering of a dump read `REFERENCES` one way. The CLI's own regex missed a target behind a comment. New kernel exports: `assertNoSpineReference`, `SYSTEM_SWITCHES_TABLE` and `dumpCarriesSystemSwitches`. A directory dump carrying a table in the search index's namespace is refused too, since a directory has no search index. `pnpm lint:spine-ddl` holds the directory's additive spine columns to the same nullable-with-no-DEFAULT rule as a scope's.

- 6f532ef: A scope's dump and restore no longer skip a table whose name merely looks like SQLite's reserved `sqlite_` prefix. The filter read `name NOT LIKE 'sqlite_%'`, where `_` matches any character, so a table called `sqlitedata` or `sqlite1` was left out of the export and survived a restore's drop sweep. It now reads `NOT GLOB 'sqlite_*'`, which matches the prefix literally. The directory dump and the CLI's scope read had the same filter.
- Updated dependencies [b213bfc]
  - @substrat-run/contracts@0.129.0
  - @substrat-run/model-view@0.2.31

## 0.37.2

### Patch Changes

- Updated dependencies [260fb5a]
- Updated dependencies [4ba2a52]
- Updated dependencies [f79e8ba]
- Updated dependencies [ba75c81]
  - @substrat-run/contracts@0.128.0
  - @substrat-run/model-view@0.2.30

## 0.37.1

### Patch Changes

- @substrat-run/contracts@0.127.0
- @substrat-run/model-view@0.2.29

## 0.37.0

### Minor Changes

- 31f2f1d: boundary-lint R10: a deployable vertical's worker must mount `invocationLog` as the first registration on its app, with a `routerSecret`. Without it the vertical writes no verified per-request stamp, and the dashboard's Logs (Lines, Requests, Patterns) stay empty for it, silently and through any number of redeploys. `substrat-boundary-lint` fails on it. `substrat push` reports it as a warning and still deploys. The dashboard's empty Logs state now names both causes: a version deployed before per-request logging, or a worker that doesn't mount the middleware.

### Patch Changes

- Updated dependencies [31f2f1d]
  - @substrat-run/boundary-lint@0.6.0

## 0.36.4

### Patch Changes

- Updated dependencies [6d57761]
- Updated dependencies [c78e713]
- Updated dependencies [e1526a0]
  - @substrat-run/contracts@0.126.0
  - @substrat-run/model-view@0.2.28

## 0.36.3

### Patch Changes

- Updated dependencies [e8d4860]
  - @substrat-run/contracts@0.125.0
  - @substrat-run/model-view@0.2.27

## 0.36.2

### Patch Changes

- Updated dependencies [02942e0]
- Updated dependencies [45421e8]
  - @substrat-run/contracts@0.124.0
  - @substrat-run/model-view@0.2.26

## 0.36.1

### Patch Changes

- Updated dependencies [f56e9eb]
- Updated dependencies [6b3cb45]
- Updated dependencies [ae19d01]
- Updated dependencies [30b09c6]
  - @substrat-run/contracts@0.123.0
  - @substrat-run/model-view@0.2.25

## 0.36.0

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

- 9ed127c: `substrat push` reads the declared surface again when the vertical is named by a relative directory (`substrat push demos/ticket0`). 0.35.0 wrote that path into an import specifier, where a relative path is a bare package name, so every such push failed with "Cannot find package".
- Updated dependencies [0803833]
  - @substrat-run/contracts@0.122.0
  - @substrat-run/model-view@0.2.23

## 0.35.0

### Minor Changes

- 6fc9950: Cross-vertical events gain a replay lever, an edge-health view, a payload-schema rule in CI, and a promote refusal (#1705).

  **The replay lever.** `HostAdmin.moveImportCursor(actor, tenantId, scopeId, move)` moves a consumer's watermark on the edge from one producer vertical. `mode: 'replay'` re-delivers after a point (`after: null` is the whole history). It needs `acknowledge: 'rerun-handlers'`, because every importing handler runs again, and anything they send or call outside the app happens again (`REPLAY_EFFECT`). `mode: 'skip'` passes events over up to a point (`through: 'now'`). It needs `acknowledge: 'skip-events'`, and a later replay can reach back to what it skipped. A replay moves the replayed range's delivery and journal rows into the new spine table `_substrat_import_replays`, under the act's `replayId`, rather than deleting them. The producer is resolved from the directory in the consumer's tenant, never taken from the caller. `@substrat-run/control-plane-api` serves it as `POST /tenants/:t/scopes/:s/import-cursor` to staff and to the tenant's own credential, and refuses a missing acknowledgement in those words. `@substrat-run/vertical-host` adds `POST /internal/import-cursor` (optional `importCursorLocal`, 501 when absent), and `VerticalClient.importCursorMove` reaches it. On the control plane, `CloudflareScopeHostOptions.importCursorDelegation` routes the move to the deployment serving the scope.

  **Edge health.** `crossVerticalHealth(host, { actor, tenantId, crossVertical })` reads every edge of one tenant live, through the sweep's own reach: `caught-up`, `behind` (with the oldest waiting event's lag), `paused` (by the producer's grant or the consumer's door), `unresolved`, or `unavailable` when a side could not be asked. `unavailable` never renders as healthy. Each edge carries its last delivering sweep pass and the last one that did not deliver. `GET /tenants/:t/cross-vertical/edges` serves it. The dashboard shows it per app, and the console per scope, both with the lever behind a ticked acknowledgement.

  **D-22 for exported events.** `exportedEventSchemasOf(operations, eventsExportedBy(…))` derives each exported type's payload as JSON Schema, and `emitModel(…, { exports })` carries it in `model.json` (omitted when empty, so no existing model changes). `pnpm lint:export-schemas --base <ref>` compares it with the merge-base. At an unchanged schemaVersion it refuses a removed, retyped, newly required or no-longer-required field, and a schemaVersion that went down. A base the checkout lacks is exit 2, never read as a new file. CI runs it on every PR and push.

  **The promote refusal.** `promoteVersion` refuses a version that drops or re-versions an exported (type, schemaVersion) the outgoing version promised and a running consumer imports, unless acknowledged with `exportBreak` (`substrat promote --ack-export-break`). The refusal counts the break and names no tenant. `HostAdmin.promotionImpact` lists the affected apps, and the promote route returns that list with a 409: a confined caller sees its own tenant's apps and a count of the rest. `@substrat-run/contracts` adds `exportsOfManifestJson` and `exportBreak`.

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
- Updated dependencies [45b927e]
  - @substrat-run/contracts@0.121.0
  - @substrat-run/model-view@0.2.22

## 0.34.1

### Patch Changes

- @substrat-run/contracts@0.120.0
- @substrat-run/model-view@0.2.21

## 0.34.0

### Minor Changes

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

- Updated dependencies [bb10d6d]
- Updated dependencies [929ec09]
- Updated dependencies [a9cfc4a]
- Updated dependencies [2c65b67]
- Updated dependencies [8009cd1]
- Updated dependencies [b080e0f]
- Updated dependencies [e7113ea]
  - @substrat-run/contracts@0.119.0
  - @substrat-run/boundary-lint@0.5.0
  - @substrat-run/model-view@0.2.20

## 0.33.2

### Patch Changes

- Updated dependencies [030fafd]
- Updated dependencies [56a931b]
- Updated dependencies [429cc84]
  - @substrat-run/contracts@0.118.0
  - @substrat-run/model-view@0.2.19

## 0.33.1

### Patch Changes

- Updated dependencies [6504a99]
- Updated dependencies [aabc227]
- Updated dependencies [fb37a3e]
- Updated dependencies [44299a1]
- Updated dependencies [d7eb089]
- Updated dependencies [105a4c3]
- Updated dependencies [a8c2c64]
- Updated dependencies [2fa5147]
- Updated dependencies [1f223f5]
  - @substrat-run/contracts@0.117.0
  - @substrat-run/model-view@0.2.18

## 0.33.0

### Minor Changes

- 7bfccc5: `substrat push` and `substrat push --check` now say what they are doing about the entity
  model: `entity model: 19 entities (model.json)` when the vertical carries one, and a
  one-line `note:` naming the artifact when it does not.

  The absence of a `model.json` is still legitimate and still pushes — a vertical that has
  not adopted the entity registry is not an error and this does not make it one. What it
  stopped being is silent. The CLI has had the fact in hand since #1214 and printed it
  nowhere, so the first and only place a builder learned their deployed version carried no
  model was the dashboard's Model tab, after a successful deploy, telling them so. That is
  the wrong end of the loop for something a local gate could have said before the upload.

  Stated in both directions deliberately: the count on a push that DOES ship a model is what
  makes its absence conspicuous the next time, and it is the cheapest confirmation that the
  file being emitted is the file being shipped. Under `--check --json` the line rides stderr
  beside the lint notes, so the registry stays the only thing on stdout.

### Patch Changes

- Updated dependencies [e22db55]
- Updated dependencies [a67c59b]
- Updated dependencies [45d2f15]
- Updated dependencies [e99332e]
  - @substrat-run/contracts@0.116.0
  - @substrat-run/model-view@0.2.17

## 0.32.5

### Patch Changes

- Updated dependencies [1a6fe4d]
  - @substrat-run/contracts@0.115.0
  - @substrat-run/model-view@0.2.16

## 0.32.4

### Patch Changes

- Updated dependencies [f58aa74]
  - @substrat-run/contracts@0.114.0
  - @substrat-run/model-view@0.2.15

## 0.32.3

### Patch Changes

- Updated dependencies [c146761]
- Updated dependencies [c3c92e9]
- Updated dependencies [2fc7187]
- Updated dependencies [7e6f925]
  - @substrat-run/contracts@0.113.0
  - @substrat-run/model-view@0.2.14

## 0.32.2

### Patch Changes

- Updated dependencies [c697b15]
- Updated dependencies [db6a96f]
- Updated dependencies [221f94a]
  - @substrat-run/contracts@0.112.0
  - @substrat-run/model-view@0.2.13

## 0.32.1

### Patch Changes

- Updated dependencies [f08bfc4]
- Updated dependencies [aaafae3]
- Updated dependencies [1b2506c]
  - @substrat-run/contracts@0.111.0
  - @substrat-run/model-view@0.2.12

## 0.32.0

### Minor Changes

- d05689d: Declared-vs-observed findings: the platform now knows what an app **promised** to do, and can say where that differs from what it has actually done.

  A push carries a new piece of metadata — every event type each module declares it emits or consumes, tagged with the module that declared it. That fact previously existed only inside a module manifest in the bundle, so nothing outside the running code could ask "what is this app supposed to produce". With it, an app's dashboard reports a handful of gaps that no traffic-sampling tool can find, because they are gaps where nothing happened: an event type a module declares and has never recorded, a handler that has never had anything to do, a provider the app is set up to use that nobody has connected, and one that is connected but no longer usable.

  Every one of these is a statement about declarations, not a fault, and the wording says so. A provider with no connection is described as work that waits rather than work that fails, because that is what actually happens — connecting it later releases whatever has queued up behind it. Required capabilities the platform binds itself, like an OIDC issuer, are not reported as unconnected providers.

  Two cases deliberately report that they cannot answer instead of answering wrongly. An app running a version pushed before this metadata existed says so, rather than appearing to declare nothing at all; and if an app has recorded more distinct event types than can be compared in one pass, the event findings are withheld rather than calling a type dead because it fell off the end of a list.

  An app whose modules declare no events at all is a third thing, and it now reads as itself: it declares none, which is a fact, rather than as a version too old to ask. It keeps its provider findings, which never depended on declared events. And where either side of the comparison had to be cut short, the card's counts say so rather than printing a partial number as a total — a findings view may not claim to have checked what it never saw.

### Patch Changes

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
  - @substrat-run/model-view@0.2.11

## 0.31.2

### Patch Changes

- Updated dependencies [7aa3ea5]
- Updated dependencies [1e175ce]
  - @substrat-run/contracts@0.109.0
  - @substrat-run/model-view@0.2.10

## 0.31.1

### Patch Changes

- Updated dependencies [5cf7ae4]
- Updated dependencies [44b53e4]
  - @substrat-run/contracts@0.108.0
  - @substrat-run/model-view@0.2.9

## 0.31.0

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

- Updated dependencies [4a6c4c3]
  - @substrat-run/contracts@0.107.0
  - @substrat-run/model-view@0.2.8

## 0.30.5

### Patch Changes

- @substrat-run/contracts@0.106.0
- @substrat-run/model-view@0.2.7

## 0.30.4

### Patch Changes

- @substrat-run/contracts@0.105.0
- @substrat-run/model-view@0.2.6

## 0.30.3

### Patch Changes

- Updated dependencies [dd999a9]
  - @substrat-run/contracts@0.104.0
  - @substrat-run/model-view@0.2.5

## 0.30.2

### Patch Changes

- Updated dependencies [dc9995c]
- Updated dependencies [adf6bfb]
  - @substrat-run/contracts@0.103.0
  - @substrat-run/model-view@0.2.4

## 0.30.1

### Patch Changes

- Updated dependencies [e7115b2]
- Updated dependencies [3e67ebe]
  - @substrat-run/contracts@0.102.0
  - @substrat-run/model-view@0.2.3

## 0.30.0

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
  - @substrat-run/model-view@0.2.2

## 0.29.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [0cd3055]
- Updated dependencies [4b159da]
- Updated dependencies [d1a5a58]
- Updated dependencies [8912fb8]
- Updated dependencies [6b3e466]
  - @substrat-run/contracts@0.100.0
  - @substrat-run/model-view@0.2.1

## 0.28.0

### Minor Changes

- 92a3a98: `envSpec` is declared once, in the code (#1206). `substrat push` now reads the vertical's
  config surface off the same import it already makes for `permissions`: the entry named by
  `substrat.permissions` may re-export the manifest's spec as `envSpec`, and when it does,
  that code-side declaration — the copy the worker actually reads at runtime — is what the
  push uploads. Before this, push read only package.json `substrat.envSpec`, so a key added
  to `src/manifest.ts` alone was a key nobody could ever set: no settings-form field, no
  stored value, and the app silently serving the manifest default.

  A vertical that has not adopted the export pushes exactly as before (package.json's copy
  still ships). One that has adopted it and still carries a _drifted_ package.json copy is
  refused — with the differing keys named — rather than warned; an identical leftover copy
  passes with a note to delete it. `substrat push --check` runs the same refusal and reports
  the code-declared keys (in `--json` too), so CI catches the drift before a push does, and
  `preview create` goes through the same path. The scaffold template now declares its
  settings once, in `src/manifest.ts`, re-exported from `src/provision.ts` — the generated
  package.json carries no `envSpec` block.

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

### Patch Changes

- Updated dependencies [e398034]
- Updated dependencies [74a7ee2]
- Updated dependencies [28a82c0]
- Updated dependencies [d124e9a]
- Updated dependencies [8e29866]
- Updated dependencies [02793d9]
  - @substrat-run/contracts@0.99.0
  - @substrat-run/boundary-lint@0.4.2
  - @substrat-run/model-view@0.2.0

## 0.27.0

### Minor Changes

- c469490: `substrat model view` — render `model.json` as a self-contained HTML page (an ER diagram of
  the entities and their `parents` edges, a card per entity with the primary key, natural key
  and `erasable` fields marked, plus any declared lifecycles) and print its path. Inline CSS
  and SVG, no script and no external reference, so it opens from a file path with no server
  and no network — which is what makes it usable at the design gate, where approving a
  diagram of your own domain beats approving prose about it. It reads the emitted artifact
  `lint:model --check` gates, needs no login, and writes to a temp file unless `--out` places
  it.
- 6e22934: `substrat push --check` — run the push's permission preflight on its own. It resolves
  `package.json` `substrat.permissions`, imports the entry, derives the registry and prints
  every key (with the module that declares it and its description), every role, every
  entity-grant shape and the digest promotion compares — then stops, before any credential is
  resolved and without a network call, so it belongs in a pull-request job. `--json` prints the
  same surface as data on a clean stdout, for a CI that diffs it against a checked-in copy.

  Every failure exits non-zero with a message naming the pointer: a missing declaration, a
  pointer naming a file that has moved, an entry that stopped exporting `permissions`, and — new
  diagnostic, on the push path too — an entry that cannot be bundled and imported outside the
  vertical's runtime. Verticals gating this in CI can drop their deep import of
  `@substrat-run/cli/dist/push.js`, which was never a public surface.

### Patch Changes

- 4e190d8: `substrat preview` reads a refused response the way every other command does. Its own
  error reader was the last one left over from before the shared RFC 9457 reader landed, so
  a preview failure printed a slice of raw JSON where `push` and `promote` printed the
  sentence and the code. The shared reader also learned the pre-#113 `{ error, issues }`
  validation body: a Zod refusal's issues now print as named fields under the message
  (`ttlHours: Expected number, received string`) instead of `invalid request` alone, on
  every command rather than only on `preview`.
- a6d9f80: The unserved-UI preflight now recognises the pre-#340 inline pattern before it has been
  built, and `preview create` accepts `--allow-unserved-ui`.

  The exemption looked only for an `assets.generated.*` module under `src/` — build output,
  normally gitignored, and written by the very build step this check deliberately precedes. It
  therefore found the file on a machine where an earlier build had left one and never on a
  fresh checkout, so CI was refused for a UI the push would in fact have served. It now also
  accepts source that **imports** the module, which is the half that is committed.

  `substrat preview create` called the same `push()` without forwarding `--allow-unserved-ui`,
  so the flag the refusal names was accepted and silently dropped — on the path most likely to
  meet the check, since previews run per-PR.

  Reading the import needs a scanner that can tell one from a comment or a quoted string, and
  `boundary-lint` already had it — so `maskSource` (comments, string bodies and regex literals
  blanked, every offset kept) is now exported rather than copied. The CLI matches against the
  masked copy and reads the specifier back out of the original at those offsets.

- Updated dependencies [05de166]
- Updated dependencies [fea0cbb]
- Updated dependencies [07203fb]
- Updated dependencies [a6d9f80]
  - @substrat-run/contracts@0.98.0
  - @substrat-run/boundary-lint@0.4.0

## 0.26.5

### Patch Changes

- Updated dependencies [9fcfebc]
  - @substrat-run/contracts@0.97.0

## 0.26.4

### Patch Changes

- Updated dependencies [db5a3da]
  - @substrat-run/contracts@0.96.0

## 0.26.3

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

- 48c1327: `substrat push` now runs the layer rules before it builds anything, and refuses on a
  violation. Until now `boundary-lint` ran only inside this repo's CI and the builder studio,
  so a vertical developed anywhere else was built, uploaded and admitted having been checked
  by nothing — the ambient-env ban, private tables, the clock rule and the engine-catch rule
  were advisory for exactly the code that reaches production. The refusal names file, line and
  rule. Two cases print a note and push normally rather than refusing, each naming what went
  unchecked: a project whose module code the linter cannot find (nothing was checked), and one
  whose declared engines do not resolve under `node_modules/@substrat-run` (everything but R5,
  which has no table-ownership map to judge against). `--skip-lint` deploys ungated code
  deliberately and says so in the output.
- Updated dependencies [d9ab34d]
  - @substrat-run/contracts@0.95.1

## 0.26.2

### Patch Changes

- 171f9eb: `scope pull` and `scope restore` refuse a backup whose table or column names are not
  plain SQL identifiers. A dump names its own tables, and a name is interpolated into
  SQL because a bind parameter cannot stand in for an identifier — so a crafted
  `.dump.json` or `.sqlite` could close the quoting and run statements of its own
  against the local file. The names are now checked before any of them reaches SQL,
  and the error says which one was refused.

  A dump's schema text is held to the same line: `scope pull` compiles a table's DDL
  as a single statement rather than executing everything the text contains, so
  `CREATE TABLE x (…); ATTACH DATABASE …;` creates the table and nothing else, and a
  DDL that does not create the table it is declared for is refused.

- c41fbf0: `substrat.usesModels` reaches the push again, so a vertical that declares it gets `env.AI`.

  The declaration was read from package.json, typed on the push options, sent by `push()`
  and honoured by the control plane — but `cli.ts` never passed it from the meta into
  either call site (`push`, `preview create`). So the upload always carried nothing, every
  version's manifest recorded nothing, and the control plane's binding injection — which
  requires the version to have ASKED — never fired for any vertical, on any push, from
  `#1072` until now. Nothing was red, because every link in the chain was correct on its own.

  The visible symptom was a hosted ticket0 desk answering `offline/extractive` with
  Settings → Assistant reporting a missing `CLOUDFLARE_AI_API_TOKEN` — accurate, since with
  no binding the row falls back to its HTTP transport and the platform holds no credential
  there by design.

  A vertical already pushed needs a re-push to pick the binding up: `usesModels` is
  versioned with the code, like `outbound`.

## 0.26.1

### Patch Changes

- dddf048: The CLI reads the control plane's problem documents. A refused `push`, `promote`,
  `versions` or `installs` now prints the RFC 9457 `detail`, the taxonomy `code` and — on a
  validation failure — the fields that were refused, instead of a slice of the raw JSON
  body. A control plane still answering with the legacy `{ error }` body, and a response
  that is not JSON at all, read exactly as before.
- Updated dependencies [f065a84]
- Updated dependencies [7bf77df]
  - @substrat-run/contracts@0.95.0

## 0.26.0

### Minor Changes

- 35147a9: The model runtime is bound only for a vertical that declares it (#1054). `substrat.usesModels` in package.json travels with the version, like `outbound` and `sendsEmail`, and the control plane binds `env.AI` only when the platform allows it AND the version asked — so the capability appears in a manifest diff a human reads at admit, rather than being granted to every pushed script. `ModelHost.status()` now applies exactly `createModel()`'s rule: only a row declaring a binding transport is credential-free, so a direct row's factory no longer reports a keyless provider as configured.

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

- 733469b: These packages' `test/` directories are now typechecked. Nothing they ship changes — the
  build tsconfig already emitted from `src` alone — but their `typecheck` script now compiles
  the tests too, which caught a `vertical-host` test fixture that had drifted from
  `VerticalScopeHost` and stayed green for months.
- Updated dependencies [692cb92]
- Updated dependencies [c9f3bac]
- Updated dependencies [e6dbb7b]
- Updated dependencies [568ba88]
- Updated dependencies [35147a9]
  - @substrat-run/contracts@0.94.0

## 0.25.14

### Patch Changes

- Updated dependencies [722c2cc]
- Updated dependencies [df4ffd1]
  - @substrat-run/contracts@0.93.0

## 0.25.13

### Patch Changes

- Updated dependencies [7843c4f]
  - @substrat-run/contracts@0.92.0

## 0.25.12

### Patch Changes

- Updated dependencies [75bd27c]
  - @substrat-run/contracts@0.91.0

## 0.25.11

### Patch Changes

- 7b50231: The generated deploy workflow builds a monorepo vertical's workspace dependencies before pushing. `pnpm install` only links a sibling package, and its `exports` point at a `dist/` a fresh checkout does not have — so the first hosted push of an in-repo vertical died in wrangler's bundle with `Could not resolve "@substrat-run/contracts"`. A monorepo workflow (`--path`) now carries a `Build workspace dependencies` step in both jobs: pnpm builds exactly the closure the package imports (`--filter "{dir}^..."`), yarn/npm build every workspace with a build script. A single-package repo is unchanged — it depends on published packages.
- Updated dependencies [7b50231]
  - @substrat-run/contracts@0.90.1

## 0.25.10

### Patch Changes

- 87a6571: `substrat push <dir>` builds again, instead of asking wrangler for a doubled path

  The derived wrangler config was written at a path built with `join(opts.dir, …)` and
  handed to `wrangler deploy --dry-run` as `--config`. But wrangler is spawned with `cwd`
  set to that same directory, and `dir` arrives from argv unresolved — so a relative
  `--config` was resolved a second time against the cwd:

  ```
  ✘ [ERROR] Could not read file: demos/ticket0/.wrangler.substrat.json
    ENOENT: … open '/home/runner/work/substrat/substrat/demos/ticket0/demos/ticket0/.wrangler.substrat.json'
  ```

  This is why it never showed up in a local push. Running from inside the package makes
  `dir` `'.'`, where joining twice is a no-op; only a push that NAMES a directory — which
  is every push CI makes — could double it. So the CLI worked everywhere it was tried by
  hand and failed on the one path nobody drives interactively.

  The path is now `resolve`d, via an exported `generatedConfigPath` so the invariant is
  pinned by a test rather than by the one line spelling it. The test asserts the property
  that actually matters — the path is absolute, so resolving it again against the push
  directory returns it unchanged — and goes red against the old `join`.

- Updated dependencies [ec1f8e8]
- Updated dependencies [3561f7f]
  - @substrat-run/contracts@0.90.0

## 0.25.9

### Patch Changes

- Updated dependencies [c601b68]
- Updated dependencies [2352a3b]
- Updated dependencies [4f612fc]
  - @substrat-run/contracts@0.89.0

## 0.25.8

### Patch Changes

- Updated dependencies [e401927]
- Updated dependencies [04c61c1]
- Updated dependencies [d4c66ac]
- Updated dependencies [6d71731]
- Updated dependencies [1c1f23c]
- Updated dependencies [b3c362d]
  - @substrat-run/contracts@0.88.0

## 0.25.7

### Patch Changes

- Updated dependencies [b2dac1e]
  - @substrat-run/contracts@0.87.0

## 0.25.6

### Patch Changes

- b6e7ee4: A UI the push would never serve is refused, and the rule that prevents it moved to where
  `app/` is created (#881).

  The playbook told the agent to scaffold a UI in Step 7 and to declare it in Step 9, sixty
  lines and one **optional** step apart. A build that stopped before deploying therefore
  produced a vertical whose `app/` was real, tested, and invisible in production — and the
  failure is silent at every gate that runs before it: `pnpm test` never touches `server.ts`,
  `boundary-lint` has no opinion about static files, and `substrat push` cannot complain
  because a vertical with no UI must legitimately declare no assets.

  It reached a live vertical: `training`, a gym app with a full mobile web app under `app/`,
  deployed clean and answered 404 at its own hostname. Its `runtimeNeeds` declared `entry`,
  `needsNodeCompat`, `stores` and a five-key `envSpec` — no `build`, no `assets` — so
  `app/dist` was never built, never uploaded, and `/` fell through to a Hono 404 that looks
  exactly like an unbound hostname.

  **cli**: `assertUiIsServed` runs before the bundle is built and refuses a push whose UI
  nothing would serve, with the `runtimeNeeds.assets` recipe in the message. It fires only
  where the UI is provably unreachable — `app/index.html` present, no `assets` in either
  vocabulary, and no inlined-assets module under `src/` (the pre-#340 base64 pattern serves
  its files from the worker and correctly declares nothing). `--allow-unserved-ui` is the
  deliberate override for an `app/` the tree cannot speak for: a mock, a fixture, or one
  built and deployed elsewhere.

  **create-substrat**: the assets block now lives at the UI-scaffold point in
  `.substrat/playbook.md` — _the same change that creates `app/` declares it_ — with Step 9
  carrying a back-reference instead of a second copy that can drift, plus the two adjacent
  failures that are each silent on their own (`runWorkerFirst` missing a worker-owned prefix
  answers API calls with `index.html`; an app that bakes a base URL instead of calling its own
  origin works on the author's machine and reaches nothing from a phone). Step 9 gains a
  verification gate — a deploy is not done until `curl /` returns HTML and `curl /api/me`
  returns the worker — and a triage table separating a router 404 from a worker 404. The
  same edit is ported into the source skill, and `AGENTS.md` states the rule in one line
  because it is the always-on file and the playbook is not.

  **Not fixed here, and worth its own issue:** a scaffold freezes `.substrat/playbook.md` at
  create time and nothing updates it. `main` being right for months did not help the affected
  vertical, whose 310-line copy ends at Step 8, and will not help any vertical already
  scaffolded.

  - @substrat-run/contracts@0.86.0

## 0.25.5

### Patch Changes

- @substrat-run/contracts@0.85.0

## 0.25.4

### Patch Changes

- Updated dependencies [716a9df]
- Updated dependencies [5b7fbc0]
- Updated dependencies [946dd47]
  - @substrat-run/contracts@0.84.0

## 0.25.3

### Patch Changes

- Updated dependencies [ca3377d]
  - @substrat-run/contracts@0.83.0

## 0.25.2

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

## 0.25.1

### Patch Changes

- Updated dependencies [9cfb99d]
  - @substrat-run/contracts@0.81.0

## 0.25.0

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

## 0.24.14

### Patch Changes

- Updated dependencies [48ddee6]
- Updated dependencies [43d67cb]
- Updated dependencies [bb32545]
  - @substrat-run/contracts@0.79.0

## 0.24.13

### Patch Changes

- Updated dependencies [d3c6d31]
  - @substrat-run/contracts@0.78.0

## 0.24.12

### Patch Changes

- Updated dependencies [cbc4538]
  - @substrat-run/contracts@0.77.0

## 0.24.11

### Patch Changes

- @substrat-run/contracts@0.76.0

## 0.24.10

### Patch Changes

- @substrat-run/contracts@0.75.0

## 0.24.9

### Patch Changes

- Updated dependencies [f8bf35e]
  - @substrat-run/contracts@0.74.0

## 0.24.8

### Patch Changes

- Updated dependencies [3b8533d]
  - @substrat-run/contracts@0.73.0

## 0.24.7

### Patch Changes

- Updated dependencies [f869541]
- Updated dependencies [19fb697]
- Updated dependencies [f869541]
- Updated dependencies [717600e]
- Updated dependencies [46b1cac]
- Updated dependencies [9208b4e]
  - @substrat-run/contracts@0.72.0

## 0.24.6

### Patch Changes

- Updated dependencies [ce44df8]
- Updated dependencies [ce44df8]
  - @substrat-run/contracts@0.71.0

## 0.24.5

### Patch Changes

- Updated dependencies [9bb7975]
  - @substrat-run/contracts@0.70.0

## 0.24.4

### Patch Changes

- Updated dependencies [17a82ec]
  - @substrat-run/contracts@0.69.0

## 0.24.3

### Patch Changes

- Updated dependencies [60789c8]
- Updated dependencies [aaf41b8]
- Updated dependencies [a05cd4d]
- Updated dependencies [b9dbda9]
  - @substrat-run/contracts@0.68.0

## 0.24.2

### Patch Changes

- Updated dependencies [5601fa9]
- Updated dependencies [81a8c62]
- Updated dependencies [746a885]
  - @substrat-run/contracts@0.67.0

## 0.24.1

### Patch Changes

- @substrat-run/contracts@0.66.0

## 0.24.0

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

### Patch Changes

- Updated dependencies [daae585]
  - @substrat-run/contracts@0.65.0

## 0.23.4

### Patch Changes

- Updated dependencies [c19e371]
  - @substrat-run/contracts@0.64.0

## 0.23.3

### Patch Changes

- @substrat-run/contracts@0.63.0

## 0.23.2

### Patch Changes

- Updated dependencies [39807d7]
  - @substrat-run/contracts@0.62.0

## 0.23.1

### Patch Changes

- Updated dependencies [ee491fc]
  - @substrat-run/contracts@0.61.0

## 0.23.0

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

## 0.22.2

### Patch Changes

- @substrat-run/contracts@0.59.0

## 0.22.1

### Patch Changes

- Updated dependencies [daab0d5]
- Updated dependencies [778f48a]
  - @substrat-run/contracts@0.58.0

## 0.22.0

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

### Patch Changes

- Updated dependencies [c9911ea]
  - @substrat-run/contracts@0.57.0

## 0.21.0

### Minor Changes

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

## 0.20.6

### Patch Changes

- 02ac732: fix(cli): a redacted Cloudflare fault is named for what it is (#559)

  A 5xx whose body carries `internal error; reference = <id>` now prints an
  explanation with the error: it is a Cloudflare-side infrastructure fault inside
  the platform — not a problem with the push or the code — and the reference is a
  Cloudflare support handle, recorded in the console's Operations → Failures
  view. The old framing ("a control-plane trace only its operator can resolve")
  pointed at the wrong operator. Honest refusals (4xx) and ordinary 5xx keep
  their messages untouched.

  - @substrat-run/contracts@0.55.0

## 0.20.5

### Patch Changes

- Updated dependencies [b387919]
- Updated dependencies [fa81319]
  - @substrat-run/contracts@0.54.0

## 0.20.4

### Patch Changes

- Updated dependencies [0148b77]
  - @substrat-run/contracts@0.53.0

## 0.20.3

### Patch Changes

- Updated dependencies [0e45268]
  - @substrat-run/contracts@0.52.0

## 0.20.2

### Patch Changes

- @substrat-run/contracts@0.51.0

## 0.20.1

### Patch Changes

- Updated dependencies [fa85dd8]
- Updated dependencies [5063d1c]
- Updated dependencies [d7d8fa9]
  - @substrat-run/contracts@0.50.0

## 0.20.0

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

### Patch Changes

- Updated dependencies [a13c8fb]
- Updated dependencies [f11a961]
  - @substrat-run/contracts@0.49.0

## 0.19.0

### Minor Changes

- ed35536: Add `substrat scope domain <scopeId> --domain <fqdn>` — bind a custom domain to ANY owned scope,
  not just a prod app (#509). The hostname bind path was already scope-generic; this is the
  scope-addressed surface a bare **preview** or long-lived **test** scope needs, so a pinned preview
  can carry a stable address like `crm-test.ahero.se` (the router resolves `hostname → scope` and
  serves whatever version the scope is bound to). `--surface` (default `app`) and `--canonical`
  (default: an additive alias, never demoting the `--<tag>` URL) round it out; it walks the same
  DNS/cert issuance as a prod domain.

  The dashboard gains the matching builder surfaces (a per-vertical **Previews & environments** panel
  — create/pin/delete a preview and attach a custom domain to one — and a per-scope **Bind version**
  action), and the docs get a new **Environments & previews** guide plus a sweep of the pages that
  still described the retired `dev`/`staging` channels.

## 0.18.0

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

- 0507abf: Add `substrat scope domain <scopeId> --domain <fqdn>` — bind a custom domain to ANY owned scope,
  not just a prod app (#509). The hostname bind path was already scope-generic; this is the
  scope-addressed surface a bare **preview** or long-lived **test** scope needs, so a pinned preview
  can carry a stable address like `crm-test.ahero.se` (the router resolves `hostname → scope` and
  serves whatever version the scope is bound to). `--surface` (default `app`) and `--canonical`
  (default: an additive alias, never demoting the `--<tag>` URL) round it out; it walks the same
  DNS/cert issuance as a prod domain.

  The dashboard gains the matching builder surfaces (a per-vertical **Previews & environments** panel
  — create/pin/delete a preview and attach a custom domain to one — and a per-scope **Bind version**
  action), and the docs get a new **Environments & previews** guide plus a sweep of the pages that
  still described the retired `dev`/`staging` channels.

### Patch Changes

- Updated dependencies [791e4fd]
  - @substrat-run/contracts@0.48.0

## 0.17.0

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

- 64a1451: `substrat scope bind <scopeId> --version <id>` — the per-scope rollout primitive, reached
  directly (issue #509 ask (c), part of #514).

  `bindScopeVersion` is the platform's most general version primitive — a canary ("tenant A
  gets 0.3.0 first") or a pinned tenant is just this call per scope, where a channel promote
  is a fleet-wide rebind. The route (`POST /tenants/:tenantId/scopes/:scopeId/version`) already
  existed and the console used it, but the CLI had `scope status|pull|restore|adopt-serving|rebind`
  and no `bind` — so the axis was unreachable to a builder except indirectly through previews.

  - `--snapshot` opts into fork-before-promote: the pre-migration data is archived first when
    the bind crosses a migration-digest boundary (a code-only rebind snapshots nothing), so a
    bad version leaves a rollback point — the same gate the route carries.
  - A pending version is refused unless the target is a preview scope (the #513 carve-out); the
    refusal is surfaced verbatim.

  No new route, no new concepts — the CLI simply reaches a primitive the platform already depends on.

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

- Updated dependencies [a90dec0]
- Updated dependencies [3fcf34b]
  - @substrat-run/contracts@0.47.0

## 0.16.6

### Patch Changes

- @substrat-run/contracts@0.46.0

## 0.16.5

### Patch Changes

- Updated dependencies [846af24]
  - @substrat-run/contracts@0.45.0

## 0.16.4

### Patch Changes

- @substrat-run/contracts@0.44.0

## 0.16.3

### Patch Changes

- 8b0b2d8: The generated PR-preview workflow turned every preview job red on a shell-quoting bug,
  and hid the deploy failure underneath it. The comment step built its body with a
  single-quoted `printf` whose prose read `Runs this PR's code` — the apostrophe closed the
  quote and bash died with `syntax error near unexpected token '('`. Reword to drop the
  apostrophe.

  Underneath that, the preview never actually deployed: `preview create` returned
  `400: invalid request` and exited non-zero, but `... | tee preview.out` (no `pipefail`)
  swallowed the exit code, and `grep 'https://…'` then grabbed the wrangler _deploy-endpoint_
  URL as if it were the preview URL — so the job carried on to the (broken) comment step.
  Add `set -euo pipefail` so a failed push fails the step, and take the URL only from the
  CLI's `✓ preview … →` success line.

  Finally, the CLI's HTTP helper threw away the control-plane's Zod `issues` array (reading
  only `.error`), which is exactly why a preview `400` surfaced as a bare, undiagnosable
  `invalid request`. It now appends the failing field paths so the operator can see what was
  rejected.

## 0.16.2

### Patch Changes

- @substrat-run/contracts@0.43.0

## 0.16.1

### Patch Changes

- @substrat-run/contracts@0.42.0

## 0.16.0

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

- Updated dependencies [d222905]
  - @substrat-run/contracts@0.41.0

## 0.15.0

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

- 5a9d7bd: `substrat push` with neither `substrat.runtimeNeeds` nor a wrangler.jsonc now
  refuses with the remedy — a minimal `runtimeNeeds` block and a pointer to the
  sandbox-clean worker shape — instead of surfacing readFileSync's ENOENT. The
  config resolution is extracted as `resolveWranglerConfig(dir)`.
- Updated dependencies [3c77f64]
- Updated dependencies [d59a515]
  - @substrat-run/contracts@0.40.0

## 0.14.0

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

## 0.13.2

### Patch Changes

- Updated dependencies [5afb162]
  - @substrat-run/contracts@0.38.0

## 0.13.1

### Patch Changes

- 7781cc2: Cross-lineage rebind learns `abandonData` (#389): a directory-only flip for a scope whose
  source script predates the `/internal/export` surface (#236) and so cannot be dumped at
  all. No bytes are carried — the source script's copy stays intact as the backout, and the
  scope is re-provisioned on the target via the idempotent `/verticals/:slug/instances`.
  CLI: `substrat scope rebind --abandon-data`. Also: a vertical answering an `/internal/*`
  call with non-JSON (an old script's SPA fallback) now surfaces as an actionable 502
  instead of an unhandled parse error → opaque 500.
  - @substrat-run/contracts@0.37.1

## 0.13.0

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

## 0.12.4

### Patch Changes

- e26929d: Two deploy-session papercuts named instead of swallowed (#387). A control-plane URL
  pointing at the console SPA instead of its `/api` base used to kill every command with
  `Unexpected token '<' … is not valid JSON`; each control-plane response now parses
  through one helper that, on an HTML body, names the URL it hit and the likely fix
  (`--cp` / `SUBSTRAT_CP_URL` / `substrat login`). And a stray `SUBSTRAT_SERVICE_TOKEN`
  no longer shadows a fresh login silently: the CLI warns when the env var overrides a
  stored session (and when its value is an obvious copy-paste placeholder), while auth
  precedence stays exactly as it was — CI relying on the env var is untouched.
- e9c247f: A stale workspace build now says so instead of failing confusingly (#386). In the
  monorepo the `substrat` bin is a symlink into `packages/cli/dist`, and after a pull that
  touched `src/` without a rebuild, the stale dist failed in misleading ways (a Zod
  refusal of `registry: undefined` after the field became required). Every command now
  checks src-vs-dist mtimes at startup and warns with the rebuild command when the build
  is older than its sources — a no-op for an npm-installed CLI, whose tarball ships no
  `src/`. And a deploy-manifest schema refusal at push now names the likely cause (stale
  build or outdated CLI) instead of printing a bare Zod issue list.
  - @substrat-run/contracts@0.36.1

## 0.12.3

### Patch Changes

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

- 7c9deca: `substrat versions <slug>` now agrees with `hostnames <slug>` on what a bare product
  name means (#399). A staff push pinned to a tenant registers the vertical as
  `<tenantSlug>/<name>`, so the exact-slug versions read came back empty and the CLI
  printed a lineage-fork warning against a perfectly healthy install. `versions` now
  resolves a bare name to its single workspace-prefixed registration (with a note naming
  the identity it read), lists the candidates when several prefixed registrations exist
  rather than guessing, and — when the zero-versions state IS a real fork — names the
  install-side slug from the hostname rows so the rename is one command away.
  - @substrat-run/contracts@0.36.0

## 0.12.2

### Patch Changes

- Updated dependencies [17eec41]
  - @substrat-run/contracts@0.35.0

## 0.12.1

### Patch Changes

- Updated dependencies [ab637f0]
  - @substrat-run/contracts@0.34.0

## 0.12.0

### Minor Changes

- 0b9220e: Refuse the silent lineage fork (#388). A first push of a registry id that doesn't exist yet, whose product name matches an existing lineage the push could confuse itself with (platform-owned, marketplace-listed, or the acting workspace's own), is now refused with the fix named — package.json `substrat.slug`/`substrat.tenant` decide where a push lands — instead of quietly creating a second same-named vertical whose pushes the existing installs never see. `substrat push --allow-fork` makes a deliberate second lineage explicit. Same-name-under-another-tenant stays allowed (each tenant's namespace is its own), and a builder is never told about a foreign private slug. The CLI also prints a pin-it hint while the slug is derived from the package name (a rename would fork the lineage, #399), and surfaces the control plane's refusal text directly instead of raw JSON.

### Patch Changes

- Updated dependencies [6d3429e]
  - @substrat-run/contracts@0.33.0

## 0.11.2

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

## 0.11.1

### Patch Changes

- Updated dependencies [fbf0704]
- Updated dependencies [41d01f6]
  - @substrat-run/contracts@0.31.0

## 0.11.0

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

## 0.10.0

### Minor Changes

- 3565c4c: `substrat version` (and `--version` / `-v`) prints the CLI version, and an out-of-date
  CLI now nudges you to upgrade.

  The version string is read from the package.json shipped in the tarball, so it's always
  what npm installed. The top-level flag doesn't collide with `push --version` / `promote
--version` (the _vertical's_ semver) — those remain flags to their commands; only the
  bare `argv[0]` form prints the CLI version, the same slot `--help`/`-h` already live in.

  The freshness check is driven by the control plane, not npm's `latest` tag — the server
  is the authority on whether this CLI is still _compatible_. Authenticated responses may
  advertise `x-substrat-cli-min-version` (the compat floor) and `x-substrat-cli-latest-version`;
  `push`/`promote` read them off the responses they already make (no extra round trip) and
  print a one-line upgrade hint to **stderr, TTY only** — so scripted/CI runs stay silent
  and `push`'s parseable stdout is never touched. Below the floor is flagged as a hard
  upgrade; merely behind `latest` is a gentle nudge. The advisory never throws and is a
  no-op until the server starts sending the headers.

## 0.9.5

### Patch Changes

- 81f0022: `scope pull`/`scope restore` now emit FK-ordered dumps. A dump's `tables` array
  carried no ordering guarantee, so a child table could precede its parent (e.g.
  `crm_bank_accounts` before `crm_vendors`) and a loader that inserts in array order
  tripped `FOREIGN KEY constraint failed` on the child's first row. The CLI now orders
  every table after the tables it references before writing a `.sqlite` (`pull`) or
  POSTing a restore, so parents insert first for any loader — including a control plane
  that predates the adapters' `defer_foreign_keys` fix. Cycles and self-references are
  tolerated (broken deterministically; the loader's deferral covers those rows).

## 0.9.4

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

## 0.9.3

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

## 0.9.2

### Patch Changes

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

- Updated dependencies [6901c16]
  - @substrat-run/contracts@0.27.0

## 0.9.1

### Patch Changes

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

- Updated dependencies [2bdd22b]
  - @substrat-run/contracts@0.26.0

## 0.9.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [e612b98]
- Updated dependencies [caedb1c]
- Updated dependencies [f0df69a]
  - @substrat-run/contracts@0.25.0

## 0.8.0

### Minor Changes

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

- Updated dependencies [72b1128]
- Updated dependencies [1cfce31]
- Updated dependencies [aa503c2]
- Updated dependencies [5a3ef82]
- Updated dependencies [4c275df]
- Updated dependencies [d4bf108]
  - @substrat-run/contracts@0.24.0

## 0.7.0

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

### Patch Changes

- Updated dependencies [6a86837]
  - @substrat-run/contracts@0.23.0

## 0.6.2

### Patch Changes

- Updated dependencies [bc6d0fa]
  - @substrat-run/contracts@0.22.0

## 0.6.1

### Patch Changes

- @substrat-run/contracts@0.21.0

## 0.6.0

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

## 0.5.3

### Patch Changes

- Updated dependencies [b4a6bee]
  - @substrat-run/contracts@0.19.0

## 0.5.2

### Patch Changes

- d18a247: `HostAdmin.setTenantName` + `PATCH /tenants/:tenantId` — a display-only rename (the
  slug, which registry ids key on, never moves). The dashboard's identity mirror uses
  it to keep the shared directory's tenant names in step with team names, so the CLI's
  workspace picker shows the organization, not a placeholder; the CLI now lists
  workspaces name-first.
- Updated dependencies [d18a247]
  - @substrat-run/contracts@0.18.0

## 0.5.1

### Patch Changes

- @substrat-run/contracts@0.17.0

## 0.5.0

### Minor Changes

- 0caa0a9: Account switching actually works: force past the IdP SSO cookie and the browser session.

  Before this, "sign in as a different account" was impossible: `/api/auth/logout` only
  cleared the app's own `sb_session` cookie, the IdP's SSO cookie survived, and the next
  authorize round-trip silently re-authenticated the old user — no typed email could win.
  The CLI broker added a second layer: `substrat login` reused any live browser session
  without ever showing a login screen.

  **oidc-rp**: `/api/auth/login` now passes through an allowlisted `prompt`
  (`login` | `select_account`) so the IdP re-prompts past its SSO session, and
  `/api/auth/logout?federated` chains through the issuer's `end_session_endpoint`
  (RP-initiated logout, discovery-driven; local-only remains the default so other apps
  on the shared IdP session keep theirs).

  **control-plane**: the CLI login broker accepts `fresh=1` — it skips the live browser
  session and bounces through `/api/auth/login?prompt=login`, stripping `fresh` from the
  returnTo so the post-login bounce uses the new session instead of looping.

  **cli**: `substrat login --fresh` requests exactly that flow, and
  `substrat workspaces` lists your workspaces (an alias of `whoami`).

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

## 0.4.0

### Minor Changes

- f9db289: `substrat push` resolves its workspace from the project, never the machine: `--tenant` →
  `SUBSTRAT_TENANT` → a `"substrat": { "tenant" }` pin in the vertical's `package.json`. The
  machine-wide login default is deliberately out of the chain — the first push of a slug
  **claims** `<workspace>/<slug>` for whatever workspace resolved (builder-plane.md §5), so a
  stale global default silently pointing at the wrong workspace would claim the vertical for
  the wrong owner.

  A first interactive push with no pin lists your workspaces (whoami), auto-selects a sole
  one, and offers to write the pin into `package.json` — repo-scoped, reviewable, shared with
  every teammate and CI — so the question is answered once per project, not once per push. A
  non-TTY push with no pin refuses with an actionable error instead of guessing. The push
  line now prints the full target (`pushing acme-co/crm@0.1.0 …`) so the claiming workspace
  is always visible; service-token pushes are unchanged (the platform actor has no
  workspace). `promote`/`scope pull` keep the login-default fallback — ownership is already
  checked server-side there.

  `resolveAuth` gains `useDefaultTenant: false` and a `kind: 'session' | 'service'` field;
  `readVerticalMeta` reads the new `substrat.tenant`; new `pinTenant(dir, tenant)` writes it
  back preserving the file's indentation. Docs: CLI reference gets the full command surface
  (`whoami`, `versions`, `publish`/`unpublish`, flagless `push` defaults table, first-push
  transcript) and the deploying guide explains the per-project pin.

## 0.3.1

### Patch Changes

- cb6131c: docs: point every published package's `homepage` at its substrat.net page and
  swap the stale `substrat.ahlstrand.es` doc links in READMEs for `substrat.net`.
  Add the three missing READMEs (`engine-booking`, `cli`, `control-plane-api`).
  Metadata/docs only — no code or API change; a republish is needed for the
  updated README + homepage to render on npm.

## 0.3.0

### Minor Changes

- 1cbc2be: `substrat push` carries a vertical's declared env-spec to the registry. The CLI reads
  `substrat.envSpec` from the vertical's `package.json` — the same static, code-free source it
  already reads `slug`/`name` from — and includes it in the deploy manifest, so a pushed vertical
  gets a Dashboard config form exactly like a builtin.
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

## 0.2.0

### Minor Changes

- 32abe73: **`substrat push` needs no flags.** Run it from inside the vertical and it defaults everything:

  - **dir** → `.` (the current directory).
  - **`--slug` / `--name`** → from a `"substrat": { "slug", "name" }` block in the vertical's
    `package.json`, or derived from the package name (`@substrat-run/demo-meridian` → `meridian`
    / `Meridian`).
  - **`--version`** → the registry's latest for that slug, **patch-bumped** — no more hand-tracking
    the number (falls back to the package.json version for a slug's first-ever push).

  So `cd demos/meridian && substrat push` replaces
  `substrat push demos/meridian --slug meridian --version 0.0.13 --name Meridian`. Every flag still
  works as an override. Adds `substrat` blocks to the Meridian + Callout demo package.json.

## 0.1.0

### Minor Changes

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

- cc5f2ca: **`substrat login` — a real browser login for the CLI (loopback OAuth, no change to the issuer).**

  `substrat login` now pops the browser and authenticates you as yourself — the `wrangler login` / `gh auth login` experience — instead of pasting a shared token. The CLI never talks to the issuer directly: it logs in **through the control plane**, which already brokers OIDC sign-in for the console, and gets back the same signed session it issues to a browser.

  - **The flow (PKCE, CLI ↔ control plane):** the CLI starts a localhost server, opens `…/api/auth/cli?port&state&challenge`; the broker signs the user in (bouncing through the existing `/api/auth/login` if there's no session yet, via a new same-origin `returnTo`) and redirects to `127.0.0.1:PORT/callback?code`; the CLI exchanges `code + verifier` for the session token. The token never transits a URL — only the PKCE-bound `code` does — and the exchange fails without the matching verifier.
  - **`@substrat-run/oidc-rp`**: exports `mintSession` (refactored out of `completeLogin`), `signEphemeral`/`verifyEphemeral`, `pkceS256`, and `safePath`; `mountOidcRoutes` honours a validated same-origin `returnTo`.
  - **`apps/control-plane`**: `oidcStaffBearerReader` accepts the session as `Authorization: Bearer` (the same `verifySession`, the **same staff roster** gate as the cookie); `cli-auth.ts` mounts the broker routes. Pushes are attributed to the **human**, not a shared actor. **The issuer registration is unchanged** and continues to redirect to the console.
  - **`@substrat-run/cli`**: the loopback `login` flow (default); `login --token` / `SUBSTRAT_SERVICE_TOKEN` still stores a service credential for CI. `push` sends whichever the config resolves — a bearer session (per-human) or `x-service-token` (service actor).

  Verified: oidc-rp, control-plane, dashboard and cli typecheck; a new workerd test drives the whole broker end-to-end — the PKCE round-trip issues a bearer the deploy surface accepts, a wrong verifier is refused (400), and a valid session for a non-rostered user is refused (401, fail closed).

- 9d3c4a3: **`@substrat-run/cli` is now public — published to npm under Apache-2.0.** The deploy CLI holds
  no platform IP (it builds your vertical locally and POSTs a bundle; the control plane holds the
  Cloudflare credential), so it ships permissively — the industry norm for a deploy CLI — while
  the rest of the platform stays AGPL + commercial.

  - `private: true` removed; `publishConfig.access: public`, `repository`, `homepage`, `keywords`,
    and `engines` (`node >= 20`) added; license changed from AGPL-3.0-or-later to **Apache-2.0**
    (with a per-package `LICENSE`, shipped in the tarball).
  - Install: `npm install -g @substrat-run/cli`.

  Docs: the [Deploying a vertical](https://substrat.net/guide/deploying) guide is rewritten for
  the builder plane (the `<workspace>/<slug>` prefix, `whoami`, `--tenant`, `promote`, the
  dashboard Deployments view), a new `@substrat-run/cli` reference page is added, and the
  dashboard platform page documents the Deployments tab.

- ed99919: **`substrat versions <slug>`** — list a vertical's versions and which channels point at
  them, from the CLI. The first slice of _builder self-service visibility_: seeing the
  verticals you pushed without the staff console.

  It reads the existing registry endpoints (`/verticals/:slug/versions`, `/channels`), so
  it works for staff today and — once builder-scoped authz + slug ownership land — for
  builders viewing their own verticals. Read-only; admission and prod promotion stay the
  staff trust gate (self-serve-deploy.md model B).

- 7070588: **Push forwards `compatibility_flags`, and the deploy endpoint surfaces upload failures.**

  A pushed vertical that needs a compat flag — `nodejs_compat` for Better Auth / any `node:*` import — was being uploaded **without** it: the CLI manifest, the deploy schema, and the WfP metadata all carried only `compatibility_date`. So the script couldn't start, Cloudflare rejected the upload, and `deployVertical` threw — which the generic handler flattened into an anonymous `500 {"error":"internal error"}`, undiagnosable without worker logs. Callout hit exactly this.

  - **`compatibility_flags` now travels end to end**: `substrat push` reads it from `wrangler.jsonc` into the manifest (`deployManifest`/`VerticalBundle` gain `compatibilityFlags`), and `createWfpUploader` emits it in the script metadata.
  - **The deploy endpoint wraps `deployVertical`** and returns **`502 { error, detail }`** with the runtime's actual message (the builder is authenticated — this is platform/runtime error detail, not a bad request), plus a `console.error`, instead of a blank 500.

  Verified: control-plane-api suites pass, including new tests that `nodejs_compat` survives to the uploader and that an upload failure surfaces as a 502 with detail.

- fbd2627: **A real `substrat` CLI — authenticated vertical deploys (replaces `tools/substrat-push.mjs`).**

  The push capability is now a proper package (`@substrat-run/cli`, `bin: substrat`) with a stored credential, instead of a bare script that only worked against a dev control plane.

  - **`substrat login`** stores the control-plane URL + `SERVICE_TOKEN` in `~/.substrat/config.json` (chmod 600, token prompt hidden). **`substrat push <dir> --slug --version`** builds the vertical (`wrangler --dry-run`, running its own `build.command`), assembles the manifest (DO + D1 bindings), and uploads. Auth resolves flag → env (`SUBSTRAT_CP_URL` / `SUBSTRAT_SERVICE_TOKEN`) → config.
  - **Authenticates as the platform service actor via `x-service-token`** (`serviceTokenAuth`), not the dev-only `x-platform-actor` header the old script sent. That header is trusted only under `ALLOW_DEV_ACTOR=true`, so the old script could not push to a production control plane at all; this can. No `--actor` is chosen — the service token _is_ the identity. No control-plane change: `serviceTokenAuth` was already wired.
  - Removed `tools/substrat-push.mjs`; `pnpm substrat …` (root script) and `demos/callout/wrangler.example.jsonc` point at the CLI. Push stays PENDING — admission in the console still gates serving.

  Run: `pnpm -r build` then `pnpm substrat login` → `pnpm substrat push demos/callout --slug callout --version 0.1.0`.
