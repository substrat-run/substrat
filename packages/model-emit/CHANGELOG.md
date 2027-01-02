# @substrat-run/model-emit

## 0.44.0

### Minor Changes

- c92e349: A generated entry may declare a people profile and run its scopes as facets: the supervisor is handed the read of the profile copy, as the scope class is. Such an entry needs the `@substrat-run/adapter-cloudflare` of the same release or later.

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

## 0.43.0

### Minor Changes

- 88ac57c: An app that ships both scope forms also starts where `SCOPE` binds the supervisor class alone, says there which scopes its facets hold, leaves a moved scope's old object asleep, refuses to provision a scope afresh that the caller says exists, and lets the platform read its rewind holds. Until the platform makes that change itself, a push or upload that binds `SCOPE` to `SupervisedScopeDO` is refused, and so is a push that carries `SupervisedScopeDO` without binding it as `SCOPE_SUPERVISED`.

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

## 0.42.2

### Patch Changes

- Updated dependencies [4355319]
- Updated dependencies [0e8cacf]
- Updated dependencies [768d4c5]
- Updated dependencies [d4ebb3a]
  - @substrat-run/contracts@0.299.0

## 0.42.1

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

## 0.42.0

### Minor Changes

- d636999: - model-emit: an entry with `scopes: "new-supervised"` and the broker passes `keepObjectBrokers`.
  - cli: `substrat.entry.broker: "supervised"` is accepted beside `scopes: "new-supervised"`, and the CLI refuses a pinned emitter that does not keep the broker objects.
  - adapter-cloudflare: a broker object whose delivery events were ever numbered stays an object after its rows are pruned, so no number is used twice.
- d636999: `substrat.entry.connectors: true` makes the generated worker entry mount the connectors an app defines itself (the module `substrat.connectors` names) and route the events they declare. Without it the entry is unchanged.
- d636999: Each install can limit how many new people its open sign-up admits a minute (#2773). `substrat.entry.signUp.rateSetting` names a `kind: 'count'` setting the provision module's `envSpec` declares; no value is no limit, `0` and any value that is not a whole number admit nobody, and the dashboard refuses a malformed one when it is saved. The count lives in the identity object's memory, and a newcomer past it is answered as when sign-up is closed. An app that sets `rateSetting` needs this release of `@substrat-run/vertical-auth` too: an identity object from an older one cannot count, so on an install with a limit a newcomer's sign-in fails.

### Patch Changes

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

## 0.41.7

### Patch Changes

- Updated dependencies [0a1a47f]
- Updated dependencies [b3ce7d0]
- Updated dependencies [0a1a47f]
- Updated dependencies [0a1a47f]
- Updated dependencies [a0ed486]
- Updated dependencies [8be06d9]
  - @substrat-run/contracts@0.296.0

## 0.41.6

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

## 0.41.5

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

## 0.41.4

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

## 0.41.3

### Patch Changes

- Updated dependencies [761b652]
- Updated dependencies [97be55e]
- Updated dependencies [3c69403]
- Updated dependencies [a3cf95f]
- Updated dependencies [e7fb2d3]
- Updated dependencies [e0e7f2a]
  - @substrat-run/contracts@0.292.0

## 0.41.2

### Patch Changes

- Updated dependencies [da86dc0]
  - @substrat-run/contracts@0.291.0

## 0.41.1

### Patch Changes

- Updated dependencies [2d63b53]
- Updated dependencies [534597b]
- Updated dependencies [22e6418]
- Updated dependencies [947427e]
- Updated dependencies [22eb489]
  - @substrat-run/contracts@0.290.0

## 0.41.0

### Minor Changes

- 6fe27cc: A declared lifecycle edge may be performed by a registered event consumer: `onEvent` on a state, checked against the event types the module consumes (#3824)

### Patch Changes

- Updated dependencies [c8e76dd]
- Updated dependencies [f10ebe8]
- Updated dependencies [6fe27cc]
- Updated dependencies [efec327]
- Updated dependencies [c520326]
  - @substrat-run/contracts@0.289.0

## 0.40.2

### Patch Changes

- Updated dependencies [9855f17]
- Updated dependencies [7db3541]
- Updated dependencies [93ffb1b]
  - @substrat-run/contracts@0.288.1

## 0.40.1

### Patch Changes

- Updated dependencies [4cc6657]
- Updated dependencies [9b3aad2]
- Updated dependencies [2d0d332]
  - @substrat-run/contracts@0.288.0

## 0.40.0

### Minor Changes

- 2aedd53: An app on the generated entry can be the master of an MCP chain (#4532): `substrat.entry.mcpApps` names a module exporting `mcpAppRoutes(c)`, and the entry hands `/api/mcp` the person's other apps through `workerDoor`'s new `door.mcpApps(routes)`, which exchanges the person's own bearer at this MCP endpoint, from whichever MCP client holds it (vertical-auth's new `presentedMcpBearer`), at the install's issuer for a token for each app. An entry that declares no `mcpApps` is unchanged.

### Patch Changes

- b28e304: Readers of a problem document take its sentence from `detail`, not from the deprecated `error` duplicate beside it: the app-client's batch refusal, the CLI's hostname and restore refusals, the builder studio's calls, a peer call's refusal (vertical-host's peer client, the router, the local peer router), the platform email relay's, a vertical's refusal read by the control plane, the CLI's preview poll, and the generated browser client (which reads `detail` first, then an app's own `{ error }`). The field is still written; part 2 removes it.

  A refused restore now answers one sentence, headline and cause, in `detail`.

  The CLI's hostname and restore refusals, and the email relay's, still fall back to `error` for a control plane that answers it alone (an older one); a restore refusal prints the headline from `error` and the cause from `detail` when they differ, as the control plane's 422 for an unloadable dump sends them.

- Updated dependencies [0d97032]
  - @substrat-run/contracts@0.287.0

## 0.39.4

### Patch Changes

- Updated dependencies [2bf8145]
  - @substrat-run/contracts@0.286.0

## 0.39.3

### Patch Changes

- Updated dependencies [127da4e]
  - @substrat-run/contracts@0.285.0

## 0.39.2

### Patch Changes

- Updated dependencies [79a0e80]
- Updated dependencies [24578bc]
- Updated dependencies [666646d]
- Updated dependencies [3ecd905]
- Updated dependencies [b3bb51f]
  - @substrat-run/contracts@0.284.0

## 0.39.1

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

## 0.39.0

### Minor Changes

- 4454e00: The first half of uploads straight to the customer's own storage (#4315), with nothing that calls them yet. An app declares `sourceWrites` and opens an upload session in an operation with `ctx.sourceItems.mintUpload`, then proves each later step with `ctx.sourceItems.continueUpload`; both hosts record it in two new spine tables, `_substrat_source_uploads` (one audit row per upload, kept 90 days, never a name or a key) and `_substrat_source_upload_proofs`. Contracts add the provider's upload limits and the `upload` connector declaration, the 16 MiB single-`PUT`-or-parts plan, the key the platform builds and the `rename` rule's name, the single-`PUT` and part link checks, the upload refusal reasons, and a connected folder's mode (`read` unless the tenant chooses `read-write`). `PERMISSIONS.md` shows an app's source uploads.

### Patch Changes

- Updated dependencies [ed1a82f]
- Updated dependencies [4523e1f]
- Updated dependencies [e8a1f15]
- Updated dependencies [a5ad15a]
- Updated dependencies [035cd88]
- Updated dependencies [4454e00]
- Updated dependencies [ac5928e]
- Updated dependencies [01e4e7e]
  - @substrat-run/contracts@0.282.0

## 0.38.1

### Patch Changes

- Updated dependencies [6eb82da]
- Updated dependencies [d837ebc]
- Updated dependencies [103d2e7]
  - @substrat-run/contracts@0.281.0

## 0.38.0

### Minor Changes

- af4c31f: Short-lived read links to one file kept at the customer's own storage (#4315), behind a switch that is off. An app declares `sourceReads` and mints a single-use proof in an operation with `ctx.sourceItems.mintRead`, recorded in a new `_substrat_source_reads` spine table on both hosts (kept 90 days). A connector may declare a `presign` role; host code asks with `presignSourceItem` and opens a file with `mountSourceItemOpen`. The platform redeems the proof with the app's deployment, checks the minter's key again, judges the item inside the bound folder and the link itself, and chooses the response headers from the file name. `fileSourceChange.content` gains `'at-source'`. `PERMISSIONS.md` shows an app's source reads.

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

## 0.37.0

### Minor Changes

- 924d807: #4395: an app that declares `substrat.client` serves the client its release holds at `GET /api/client.ts`, behind the sign-in `openapi.json` is behind, with an `ETag`. `docs.client` in `mountOperations`, `client` in `renderEntry`, and `substrat client --from <url> --out <file> [--check]` writes it without the app's source, reading the token from `SUBSTRAT_APP_TOKEN`.

### Patch Changes

- Updated dependencies [a62439e]
- Updated dependencies [75a34a0]
- Updated dependencies [defc3e5]
- Updated dependencies [fd57ead]
- Updated dependencies [58ae1d0]
- Updated dependencies [cf532aa]
  - @substrat-run/contracts@0.279.0

## 0.36.0

### Minor Changes

- accc763: `defineAuthRoutes` declares routes an app serves that are not operations (a sign-up, the owner claim), and `substrat.client.authRoutes` gives the generated client a typed method for each.
- 9ba20da: `renderEntry` refuses a config carrying a platform-only host option (`PLATFORM_ONLY_HOST_OPTIONS`, today `declaredEntitlements`), so a generated entry never lets an app declare itself entitled.
- cb1182e: `mountSession` takes `unbound`: `/api/me` then answers `signed-out` and `no-access` (signed in, no seat here) instead of 401, and `substrat.client.session: { "unbound": true }` types both in `me()`.

### Patch Changes

- d8a2234: D-91: the platform's exits name the scope that calls (`x-substrat-egress-caller`, replacing whatever the app wrote), the uploader marks the egress gate binding `isolated` only for a release whose main module is a trusted platform host build, and the fence re-reads that build's state and asks the directory (`gatedCaller`) for the caller's app and kind before it passes a call or injects a credential: a revoked build is refused, an unknown one is inert. All behind `PLATFORM_HOST` and `GATED_FENCE`, off by default.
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

## 0.35.0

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
- 590b84a: An app on the generated entry can be the target of an MCP chain (#4532): when its modules delegate to another app on the `mcp` channel, `workerDoor`'s new `mcpDelegations` option takes that app's call to `/api/mcp` for a person, only on the MCP endpoint, only as a person the app already knows, and capped to the declared keys. An entry that declares no such delegation is unchanged.
- e5d8d49: `platformHostData` (contracts) and `platformHostDataOf` (model-emit): a fully declared entry as the data the platform's own host reads.

### Patch Changes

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

## 0.34.12

### Patch Changes

- Updated dependencies [a67af49]
- Updated dependencies [27e0ee9]
  - @substrat-run/contracts@0.276.0

## 0.34.11

### Patch Changes

- Updated dependencies [6d3c8bb]
- Updated dependencies [3e1fdd1]
- Updated dependencies [c8375c3]
- Updated dependencies [f20b754]
- Updated dependencies [bc1c317]
  - @substrat-run/contracts@0.275.0

## 0.34.10

### Patch Changes

- Updated dependencies [b7d662f]
  - @substrat-run/contracts@0.274.2

## 0.34.9

### Patch Changes

- Updated dependencies [2a1959f]
  - @substrat-run/contracts@0.274.1

## 0.34.8

### Patch Changes

- Updated dependencies [9c5d997]
  - @substrat-run/contracts@0.274.0

## 0.34.7

### Patch Changes

- Updated dependencies [026fd42]
- Updated dependencies [ce328f6]
  - @substrat-run/contracts@0.273.1

## 0.34.6

### Patch Changes

- Updated dependencies [c6125f0]
  - @substrat-run/contracts@0.273.0

## 0.34.5

### Patch Changes

- Updated dependencies [36d51d9]
  - @substrat-run/contracts@0.272.1

## 0.34.4

### Patch Changes

- Updated dependencies [c580b71]
  - @substrat-run/contracts@0.272.0

## 0.34.3

### Patch Changes

- Updated dependencies [ca03b79]
  - @substrat-run/contracts@0.271.0

## 0.34.2

### Patch Changes

- Updated dependencies [63567b2]
- Updated dependencies [1c1f8b2]
  - @substrat-run/contracts@0.270.0

## 0.34.1

### Patch Changes

- Updated dependencies [4e16fa6]
- Updated dependencies [98bd6ec]
- Updated dependencies [3000ec6]
  - @substrat-run/contracts@0.269.0

## 0.34.0

### Minor Changes

- 10a7313: An install whose use of a contract acts as the person holds the offer's keys only for a person, never as itself (D-89 part C). Its contract binding names the contracts its running version uses so (`person`). The offering install marks each one beside its bound marker (`bound-person:`) and seats none of their keys for the app. Neither scope host's door admits the app to those operations on its own call or a delivery, and the checker and the peer status read do not count the keys as the app's. A person's call through the install still reaches them. An app that takes its people from another app may now offer contracts too: its door takes its master's call through an offer, with the keys passed on as `bound`, and `devPeople` does the same locally.
- 14fcab4: An install whose use of a contract acts as the person may read for that person with the keys the contract's offer opens. `offerDelegations` and `personUsesOf` derive both halves, the generated entry hands the door every module's `offers`, and the version flow serves them to the dashboard, which grants the team auth-server's exchange only to such a bound install (D-89). Such a call writes only when one owner holds both apps (D-96). A push is refused when the offers naming one contract open more keys together than a delegation can carry.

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

## 0.33.2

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

## 0.33.1

### Patch Changes

- Updated dependencies [9d2744b]
- Updated dependencies [30a9eb0]
  - @substrat-run/contracts@0.266.0

## 0.33.0

### Minor Changes

- 4e9ab92: An app's declarations, for an entry whose scopes and routes all run as facets (Track B, scope-facets.md §9): kernel's `appDeclarationsOf` states a provision module's modules, roles, grants, settings and service roles as data, `declaredApp` reads them back, and a module's declaration now carries the event payloads it states; `renderEntry` writes them into a `scopes: "supervised"` entry with `routesFacet`, which imports no provision module, and `substrat entry` makes them with the kernel the app pins.
- 3792ee8: A delegation may name a contract the app offers instead of an app (`{ contract, permissions, channels: ['peer'] }`, D-89): whichever install a tenant binds to the app for that contract may act for a person there with those keys, and no other. The door hands the keys on as `bound`, and both scope hosts count them only once they find the calling install bound for the contract (`delegationThroughBindings`); the dashboard delivers the grant to each bound install (`GET /tenants/:t/scopes/:s/contract-bindings-to`), and `PERMISSIONS.md` names the row by its contract.
- 40b9512: An offered operation names the output fields that are a person's data (D-89): those the entity it is about declares `erasable` or `outsideText` are found, and the offer's `personal` names the rest. They travel in `model.json`, the module manifest's offer and the permission registry, `PERMISSIONS.md` shows them in a Withheld column, and the promote diff and the bump classifier read a field no longer withheld as a widening. The platform's people contract withholds nothing. An output field is found under either spelling of the entity's column (`displayName` for `display_name`). The push boundary holds a registry offer row's `personal` to what the modules declare, as it holds the row's operations and keys.

  Upgrading `@substrat-run/contracts` adds `personal` to an existing offer whose operation's entity declares such a field and whose output carries it: regenerating `model.json` after the upgrade then shows the field withheld, and the bump classifier ranks that change major.

### Patch Changes

- f57eef5: A module's `peers` may name an app by name only: no operation and no key (`{ operations: [], permissions: [] }`), which grants nothing and keeps a caller pushed pinned to its tenant read under the declared name, so its contract bindings and an operator's switch-off still apply. `PERMISSIONS.md` shows such a row as "none (name only)", holding nothing.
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

## 0.32.0

### Minor Changes

- fd59c8d: An upload carries a supervised delivery broker's facet, behind the switch that ships a scope's facet: `substrat push` packages it once the control plane lists `broker-facet`, the push route binds it beside a supervised scope's facet, the platform's broker forwards to the supervisor the generated entry registers, and the broker's relay goes through its supervisor's handle, pinned to its tenant.
- c0e7cef: An export read can name a wanted type as a member of a contract (`ExportReadInput.offered`, D-89). The producer then releases it to an app bound to the scope for that contract, without the export's `readPermission`, and stamps each event with `offered`. A switched-off or unbound app gets what it always got. Nothing asks for it yet. `PERMISSIONS.md` lists the event members each offer releases, with the read key each skips, and refuses an offered event the module does not export. The release classifier reports events received through an offer separately from the permission keys a bound install holds.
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

## 0.31.0

### Minor Changes

- 06c68d8: A module can take an event through a use (D-89): `events.uses: [{ use: '@acme/items@1', event: 'item-added' }]`, with its handler at `imports['@acme/items@1']['item-added']`. An event its producer stamps as that member (`offered`) runs the handler as this app, from whichever install the tenant bound, with no `peers` entry; the kill switch still holds. `PERMISSIONS.md` lists each such event. Nothing stamps an event yet.
- 477bc89: A use of a contract says whom it acts as and whether a person's data reaches the app (`as: 'person'`, `personalData: true`), and PERMISSIONS.md shows every use that way (D-89).

### Patch Changes

- Updated dependencies [39fbd5d]
- Updated dependencies [06c68d8]
- Updated dependencies [175d316]
- Updated dependencies [9cff2d3]
- Updated dependencies [e36b63b]
- Updated dependencies [477bc89]
  - @substrat-run/contracts@0.263.0

## 0.30.4

### Patch Changes

- Updated dependencies [982b7b0]
- Updated dependencies [59d7da9]
- Updated dependencies [e093f4c]
  - @substrat-run/contracts@0.262.0

## 0.30.3

### Patch Changes

- Updated dependencies [fca8335]
  - @substrat-run/contracts@0.261.0

## 0.30.2

### Patch Changes

- Updated dependencies [edaa457]
- Updated dependencies [864118e]
- Updated dependencies [8597299]
- Updated dependencies [ba7cf2d]
  - @substrat-run/contracts@0.260.0

## 0.30.1

### Patch Changes

- Updated dependencies [a60d8bf]
- Updated dependencies [6ef7c6c]
- Updated dependencies [2969d4f]
- Updated dependencies [e43f657]
  - @substrat-run/contracts@0.259.0

## 0.30.0

### Minor Changes

- 142f702: Open sign-up can be narrowed to whom an app's own operation admits (`substrat.entry.signUp.admits`, #4578): the door runs it as the newcomer before the record, and a refusal admits nobody. The CLI refuses a model-emit that would drop it.

### Patch Changes

- Updated dependencies [1d8617a]
  - @substrat-run/contracts@0.258.0

## 0.29.0

### Minor Changes

- 1b35a45: The generated browser client gets `me()`, the session read at `/api/me`, when `substrat.client` declares `session: true`.
- 29a41f3: An operation declared to wait is documented with both its answers, the 200 beside the run and the 202 with where to follow it, and its generated client method follows a 202 to the run's end (D-90).

### Patch Changes

- Updated dependencies [6589d68]
- Updated dependencies [29a41f3]
- Updated dependencies [60d1432]
- Updated dependencies [68e95a6]
- Updated dependencies [31df219]
- Updated dependencies [49ab03a]
  - @substrat-run/contracts@0.257.0

## 0.28.1

### Patch Changes

- Updated dependencies [dc3b321]
- Updated dependencies [8be7d9e]
- Updated dependencies [244f40a]
- Updated dependencies [244f40a]
  - @substrat-run/contracts@0.256.0

## 0.28.0

### Minor Changes

- 975c855: An app that owns its people can take a call another app makes for one of them (D-96). `workerDoor` takes `delegations`, and `substrat entry` writes it for an app whose modules delegate to another app on the `peer` channel; that app must be in `substrat.calls` and admitted in `peers`. The person is who the receiving app's own directory knows, and the call can only read: `getScope`'s `delegation.readOnly` makes both hosts refuse and roll back an operation that changed a row.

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

## 0.27.0

### Minor Changes

- d7003e9: The generated browser client exports `reads`: every declared `GET`, named with its input and not made, for a library that asks for several at once. A client that only writes is unchanged.
- d7003e9: The generated entry serves `POST /api/reads`, many of the app's own declared reads in one request. An app with a route of its own at that path moves it.
- b5437b5: `substrat.entry.scopes: "new-supervised"` runs both scope classes in one app: the scopes it has stay one object each, and a new one starts behind the platform's supervisor. The generated entry exports the second class, and `substrat push` and `substrat serve` bind it. A push still asks the control plane first, and none ships supervised scopes yet.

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

## 0.26.0

### Minor Changes

- a2f0da0: `renderClientFrom` and `clientConfigs` render a browser client from a `substrat.client` declaration and the loaded modules it names, for `substrat client`. The emitted file's header names that command.

### Patch Changes

- Updated dependencies [be34991]
- Updated dependencies [6ce4608]
- Updated dependencies [16bd071]
- Updated dependencies [e326f84]
  - @substrat-run/contracts@0.253.0

## 0.25.0

### Minor Changes

- 95ead02: A module manifest can declare the contracts it `offers`, each with the operations serving it and the keys they check (`offersDeclaredBy` reads them off the model). `PERMISSIONS.md` renders them in an "Offered to bound installs" section. Both scope hosts' peer doors admit an install a tenant bound for an offered contract (a `bound:<contract>` marker naming that install, `boundMarker`) to that contract's operations alone, and the checker lets it hold only the keys of the contracts a live marker binds it for on that scope (`boundOfferedKeys`). Nothing seats a marker yet. The bump classifier reads that section, so a changed offer is a flagged minor rather than an unread section judged major.

### Patch Changes

- Updated dependencies [586b68e]
- Updated dependencies [9b4fb38]
- Updated dependencies [95ead02]
- Updated dependencies [5b27b96]
  - @substrat-run/contracts@0.252.0

## 0.24.7

### Patch Changes

- f44afc9: A child scope type may declare `accepts: ['app']`, and then host code of its parent calls it as the app itself (`getChildScope` with `actor: { kind: 'app', moduleId }`), through that module's system door in the child (K-64, #2995). Off unless declared; the child's store door still takes a person only. The public `getSystemScope` and `getSystemAttachments` refuse a child its type keeps behind the parent, as `getScope` does, so the system door is no way round the declaration; schedules, job passes and relayed calls still run in every child.
- Updated dependencies [f44afc9]
- Updated dependencies [89b0727]
- Updated dependencies [22ca6c0]
- Updated dependencies [00afcf5]
- Updated dependencies [cb9640e]
  - @substrat-run/contracts@0.251.0

## 0.24.6

### Patch Changes

- Updated dependencies [a0dce40]
- Updated dependencies [7a8debb]
- Updated dependencies [b1e5c87]
- Updated dependencies [08d3799]
- Updated dependencies [2896605]
- Updated dependencies [91b625f]
- Updated dependencies [60e2c97]
  - @substrat-run/contracts@0.250.0

## 0.24.5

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

## 0.24.4

### Patch Changes

- Updated dependencies [2fd5b6f]
  - @substrat-run/contracts@0.248.0

## 0.24.3

### Patch Changes

- Updated dependencies [2af1c05]
- Updated dependencies [2b7a4dc]
- Updated dependencies [5b670f6]
- Updated dependencies [af3f2f3]
- Updated dependencies [c223c24]
  - @substrat-run/contracts@0.247.0

## 0.24.2

### Patch Changes

- Updated dependencies [d504f6a]
  - @substrat-run/contracts@0.246.0

## 0.24.1

### Patch Changes

- Updated dependencies [5054c19]
- Updated dependencies [353ad2b]
  - @substrat-run/contracts@0.245.0

## 0.24.0

### Minor Changes

- ec0b09a: A manifest's `delegations` may give an acting app the person's own keys, `permissions: 'own'` (#3360), in place of a key list. It names `mcp`. Every module naming one actor declares the same form, and `own` beside a list is refused. The registry carries it to `substrat push`, the push boundary and the dashboard's delivery, which hands it to the team auth-server as the grant form #3360 added. `PERMISSIONS.md` renders it, the promote diff itemises a move onto it as a widening (`ownKeys`, `listed`), and the bump classifier ranks that move minor and flagged, and a move off it major. The peer door (vertical-host's worker door, the dev issuer's people) takes a declaration of either form and caps nothing by `own`, which never reaches it.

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

## 0.23.0

### Minor Changes

- 9b11546: K-67, off by default: a generated entry's store call from a route of the app's own can be the signed-in person's without route code asking. `workerDoor` takes `storeCalls(env)`, which decides who a `door.storeCall` naming no `onBehalf` is for (`'person'` obtains the session's token as `onBehalf: 'session'` does, and keeps sessions' refresh tokens), and `onBehalf: 'app'` makes the app's call regardless. `renderEntry` (and `substrat entry`) writes it for an app declaring scope stores and routes, read from `SUBSTRAT_STORE_CALL_PERSON`, which the uploader binds only for the apps the control plane's `VERTICAL_STORE_CALL_PERSON` names (exact app IDs, none by default, never fleet-wide). `oidcRpAuthProvider` takes `keepRefreshTokens: false`: with a refresh store, nothing new is asked for or kept and logout still deletes a kept row; `sessionToken` answers `reauth` for a session that keeps no refresh token before it asks the issuer anything.

### Patch Changes

- Updated dependencies [64e5134]
- Updated dependencies [feaa989]
- Updated dependencies [9b11546]
  - @substrat-run/contracts@0.243.0

## 0.22.1

### Patch Changes

- 415e795: What a builder's tools write and say uses app and published module instead of vertical and engine (D-75): the `PERMISSIONS.md` text and the generated entry's and client's comments, `model-emit`'s refusals, `boundary-lint`'s rule messages, and the bump classifier's labels. The classifier reads a `PERMISSIONS.md` written in the earlier words as the same surface, so regenerating one ranks as prose only.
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

## 0.22.0

### Minor Changes

- fa4b20b: A scope type may name the role its owner is seated in (`ownerRole` on a scope type declaration, one of the type's own roles). Provisioning and the owner hand-over seat that role on a scope of the type, and `ownerRoleKey` stays the role for a type that names none. The registry carries it only when declared, so no permission digest moves; the permission diff, `PERMISSIONS.md` and the bump classifier show a change to it.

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

## 0.21.0

### Minor Changes

- fe741d0: Each install can close an app's open sign-up for itself (#3378). `substrat.entry.signUp.setting` names a setting the provision module's `envSpec` declares, and not a secret. The door reads that install's resolved value and lets a newcomer in only when it is `open` or has no value. `closed`, or any other value, keeps them out, so a mistyped value never opens sign-up. With no `setting`, sign-up is open on every install, as before. `workerDoor`'s `signUp` takes `setting`. `renderEntry` renders it. `substrat entry` refuses a setting the `envSpec` does not declare, or declares secret, and refuses a pinned model-emit that does not render the setting.

### Patch Changes

- Updated dependencies [46f1028]
- Updated dependencies [7ada012]
- Updated dependencies [a656ccd]
- Updated dependencies [059f0e6]
  - @substrat-run/contracts@0.240.0

## 0.20.0

### Minor Changes

- 1fd6619: Module code reads the platform's profile copy of a person (K-63) with `ctx.personProfile(principal)`, read-only and scoped to the operation's own scope, through a reader each host is handed (`personProfiles` on `SqliteScopeHost` and `defineScopeDO`); the generated entry wires it to the tenant's identity directory. The profile answer also carries the person's address, kept in the same copy and removed by the same erasure.

### Patch Changes

- Updated dependencies [902ac00]
- Updated dependencies [1fd6619]
- Updated dependencies [f23ca92]
- Updated dependencies [01b36d3]
  - @substrat-run/contracts@0.239.0

## 0.19.0

### Minor Changes

- f7f9233: A local run can serve the delivery broker through the platform's supervisor: `substrat.entry.broker: "supervised"`, off by default and only beside `substrat.entry.scopes: "supervised"`, makes the generated entry export the broker's supervisor and `substrat serve` bind it with the packaged broker. Every push path refuses the opt-in. `brokerFacetCodeFrom` also reads a broker facet published from a Text module (`BROKER_FACET_KEY`).
- 79bc39d: The person contract gains a profile question (K-63): a dependent's door asks the master what a person it let in is called, keeps the name as the platform's profile copy beside their login rows, and removes it when the master erases the person, counting it on the erasure's receipt (`profiles`). Declared with `substrat.entry.people.profile`.

### Patch Changes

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

## 0.18.6

### Patch Changes

- Updated dependencies [df6a191]
- Updated dependencies [dbb7b4f]
  - @substrat-run/contracts@0.237.0

## 0.18.5

### Patch Changes

- Updated dependencies [e15f2ae]
  - @substrat-run/contracts@0.236.0

## 0.18.4

### Patch Changes

- Updated dependencies [2f55e01]
- Updated dependencies [5928fc6]
- Updated dependencies [3015eff]
- Updated dependencies [30a6a69]
- Updated dependencies [83f01d3]
- Updated dependencies [009aec8]
  - @substrat-run/contracts@0.235.0

## 0.18.3

### Patch Changes

- Updated dependencies [0cd0ce5]
- Updated dependencies [dbb0db4]
- Updated dependencies [cf6b19a]
- Updated dependencies [6330a09]
- Updated dependencies [fe47c84]
  - @substrat-run/contracts@0.234.0

## 0.18.2

### Patch Changes

- Updated dependencies [afbf6a0]
- Updated dependencies [469e099]
  - @substrat-run/contracts@0.233.0

## 0.18.1

### Patch Changes

- Updated dependencies [96a37a4]
  - @substrat-run/contracts@0.232.0

## 0.18.0

### Minor Changes

- e52d388: Open sign-up for a generated entry (`substrat.entry.signUp`): a stranger whose sign-in verified their address is let in with the role it names, and given the declared bootstrap shapes on the record its operation makes, only where nobody holds them yet (`grantEntityShapeUnheldIn`, `grantSignUpShapesLocal`, `bindNewcomer`, `workerDoor`'s `signUp`).

### Patch Changes

- Updated dependencies [33fcd4c]
- Updated dependencies [5df48d4]
- Updated dependencies [eb876b3]
- Updated dependencies [fedc0b9]
- Updated dependencies [f51992b]
  - @substrat-run/contracts@0.231.0

## 0.17.3

### Patch Changes

- Updated dependencies [aa83d58]
  - @substrat-run/contracts@0.230.0

## 0.17.2

### Patch Changes

- Updated dependencies [3c6fc24]
- Updated dependencies [ac408ee]
- Updated dependencies [560f4b5]
  - @substrat-run/contracts@0.229.0

## 0.17.1

### Patch Changes

- Updated dependencies [771d729]
  - @substrat-run/contracts@0.228.0

## 0.17.0

### Minor Changes

- 65ad95f: A generated entry can serve its scopes through the platform's supervisor, with the app's modules running in a facet that has no network: declare `substrat.entry.scopes: "supervised"`. It is off by default, and an entry that declares nothing is rendered exactly as before. A supervised entry serves new scopes only: an object that already holds a scope is refused on every call. The facet module is derived from the provision module when the bundle is built (`renderScopeFacet`), and `scopeFacetCodeFrom` reads its bundle from `SCOPE_FACET`. `substrat push` does not ship the facet yet, so no deployed app can opt in.

### Patch Changes

- Updated dependencies [0bb7447]
  - @substrat-run/contracts@0.227.0

## 0.16.0

### Minor Changes

- 757a159: Container passes (D-85): a job declared in `substrat.jobs` with `placement: "container"` runs its passes in a platform-supplied container on a curated runtime. `substrat push` bundles each pass into the release, and the upload adds the pass box that starts the container and serves the pass its run, steps, files and end through the app's own scope host. A job may declare `publicRead` (D-86): GET and HEAD to public hosts with no credentials, capped and logged. `PERMISSIONS.md` renders each job's system grant beside the schedules'.

### Patch Changes

- Updated dependencies [5417126]
- Updated dependencies [466355b]
- Updated dependencies [757a159]
- Updated dependencies [741944d]
- Updated dependencies [3722dcf]
- Updated dependencies [b8db919]
- Updated dependencies [3dfbdc0]
  - @substrat-run/contracts@0.226.0

## 0.15.4

### Patch Changes

- Updated dependencies [7560d7e]
- Updated dependencies [c5172a4]
  - @substrat-run/contracts@0.225.0

## 0.15.3

### Patch Changes

- Updated dependencies [9fb1665]
- Updated dependencies [8803a2e]
- Updated dependencies [f35dee5]
  - @substrat-run/contracts@0.224.0

## 0.15.2

### Patch Changes

- Updated dependencies [ac7d2b2]
- Updated dependencies [74f641d]
- Updated dependencies [21c6884]
- Updated dependencies [ded5691]
- Updated dependencies [2bb922f]
  - @substrat-run/contracts@0.223.0

## 0.15.1

### Patch Changes

- Updated dependencies [1641e0e]
- Updated dependencies [4679062]
  - @substrat-run/contracts@0.222.0

## 0.15.0

### Minor Changes

- 95aebd0: An app's `/api/docs` shows its event contract beside its HTTP API (#3691). `mountOperations(…, { docs: { modules } })` serves the AsyncAPI 3 document of what those modules send and receive at `/api/asyncapi.json`, behind the same sign-in as `/api/openapi.json`, and the page offers both as one Scalar reference with a switch between **HTTP API** and **Events**: channels, send and receive operations, and each message's payload schema. The kernel exports `deliveryContractOf` and `declaredPayloadsOf`, the functions the checked-in `asyncapi.json` is written with, so the served document is the same contract. The generated entry passes the modules its host registers, so an app on one gets the events section with no route or Scalar setup of its own; the scaffold's entry is re-emitted with it. An app with no event contract renders its HTTP reference alone, as before.
- 3e05673: The generated entry declares the person contract: `substrat.entry.people` takes a dependent's people from its master, and `substrat.entry.refreshTokens` lets a master's routes call another app as the signed-in person with `door.peerAs`.

### Patch Changes

- Updated dependencies [1bbc33e]
- Updated dependencies [72ae27c]
- Updated dependencies [5b5400d]
- Updated dependencies [b38a31b]
- Updated dependencies [c860c25]
- Updated dependencies [5c87f3b]
- Updated dependencies [fde5b4a]
  - @substrat-run/contracts@0.221.0

## 0.14.1

### Patch Changes

- Updated dependencies [5d5f3ed]
- Updated dependencies [289cd2f]
- Updated dependencies [1aa89fd]
  - @substrat-run/contracts@0.220.0

## 0.14.0

### Minor Changes

- 2d5929c: The platform build refuses a release whose `model.json`, `openapi.json` or `PERMISSIONS.md` is not what its source emits, naming the file, its first differing line and the fix (D-76). `substrat surface [--check]` re-emits the three files, and `renderPermissionsMd` renders `PERMISSIONS.md` at the model-emit version a vertical pins.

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

## 0.13.1

### Patch Changes

- f1c0632: `substrat serve` runs a vertical's generated worker entry locally, in workerd under the project's own wrangler, as the platform runs it: one scope provisioned and seated with its sample world, sign-in at the dev issuer, and mail written to `.data/outbox`. The Todo demo runs this way and no longer has a node dev server. Contracts exports the dev node's ids the generated entry answers from (`DEV_NODE_TENANT_ID`, `DEV_NODE_SCOPE_ID`) and the outbox mail files (`outboxMailOf`, `outboxMailSettlement`), which adapter-sqlite's `devMailOutbox` now writes through.
- Updated dependencies [c35d74d]
- Updated dependencies [2ede5c9]
- Updated dependencies [70ec2b4]
- Updated dependencies [160b373]
- Updated dependencies [8cfaf7c]
- Updated dependencies [f1c0632]
- Updated dependencies [05279ae]
  - @substrat-run/contracts@0.218.0

## 0.13.0

### Minor Changes

- 0c6706f: `renderEntry` takes `routes`: a module of the vertical's own HTTP routes, mounted after the door and before the declared operations, with `Env` and `EntryRoutes` exported for it.
- 2ba3690: vertical-host: `workerDoor` takes a vertical's own options: `me` (what `/api/me` adds), `inviteLinks` (the invite-link routes, behind the vertical's admin gate) and `members` (the platform's member verbs), which a vertical that takes its people from another app may not name.
  model-emit: `renderEntry` takes a `door` module, whose `DOOR` is spread into the generated entry's `workerDoor`, typed by the `EntryDoor` it exports, and a `host` module, whose `configureHost(host)` runs on every host the entry builds.
- 8cb1f88: model-emit: a generated entry with a routes module hands it `grantDeclaredShape`, which gives a person every bootstrap shape the provision module declares on a record a route has just linked to them, and the entry exports `hostFor`.
  boundary-lint: R10 reads the entry `substrat push` deploys, an authored `wrangler.jsonc`'s top-level `main` when there is no `runtimeNeeds`, and exports that rule, normalized, as `deployedEntryOf`.
  cli: `substrat entry` accepts an authored `wrangler.jsonc`'s `main` as the deployed entry, as `tools/entry-emit.mts` does; the `runtimeNeeds` hint names meridian's generated entry as the reference.
- 07c5d54: `renderEntry` writes a vertical's worker entry from its declared operations and provision module. Boundary-lint's R10 now reads the entry `runtimeNeeds.entry` declares, such as a generated one, instead of only `src/worker.ts`.
- f1ace58: ticket0 runs on a generated entry (#3524). `workerDoor` takes `services` (service accounts minted at provision, recorded in the identity directory, acted as with `door.service`), `ownerClaim`, `admitByAddress: false` and `unbind`, and hands a vertical's routes `door.caller`, `door.subject`, `door.liveReads` and `door.inviteDesk`. `renderEntry`, `pnpm lint:entry` and `substrat entry` read `substrat.entry.services` with the provision module's `SERVICE_ROLES`, and tell the host about them. `@substrat-run/adapter-cloudflare/client-context` exports `cloudflareClientContext` without loading `cloudflare:workers`. ticket0 serves the same routes as before, in the same order.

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

## 0.12.37

### Patch Changes

- Updated dependencies [0c989be]
- Updated dependencies [dd02b09]
- Updated dependencies [2f73fad]
- Updated dependencies [da60535]
- Updated dependencies [33d7f4e]
- Updated dependencies [80a2aa4]
- Updated dependencies [ac1eb7b]
  - @substrat-run/contracts@0.216.0

## 0.12.36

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

## 0.12.35

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0

## 0.12.34

### Patch Changes

- Updated dependencies [b6ac54e]
  - @substrat-run/contracts@0.213.0

## 0.12.33

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/contracts@0.212.0

## 0.12.32

### Patch Changes

- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0

## 0.12.31

### Patch Changes

- Updated dependencies [5c87d2a]
  - @substrat-run/contracts@0.210.0

## 0.12.30

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0

## 0.12.29

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0

## 0.12.28

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0

## 0.12.27

### Patch Changes

- Updated dependencies [5244ed9]
- Updated dependencies [03d8f69]
- Updated dependencies [866be58]
  - @substrat-run/contracts@0.206.0

## 0.12.26

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0

## 0.12.25

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0

## 0.12.24

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0

## 0.12.23

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0

## 0.12.22

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0

## 0.12.21

### Patch Changes

- Updated dependencies [53679f8]
- Updated dependencies [5f0276e]
- Updated dependencies [d08db0d]
- Updated dependencies [f648aa8]
  - @substrat-run/contracts@0.200.0

## 0.12.20

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0

## 0.12.19

### Patch Changes

- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [70d8dc5]
- Updated dependencies [f57381d]
- Updated dependencies [e52951e]
  - @substrat-run/contracts@0.198.0

## 0.12.18

### Patch Changes

- Updated dependencies [f3c4166]
  - @substrat-run/contracts@0.197.1

## 0.12.17

### Patch Changes

- Updated dependencies [2fd76c2]
  - @substrat-run/contracts@0.197.0

## 0.12.16

### Patch Changes

- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0

## 0.12.15

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0

## 0.12.14

### Patch Changes

- Updated dependencies [0dab770]
  - @substrat-run/contracts@0.194.0

## 0.12.13

### Patch Changes

- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0

## 0.12.12

### Patch Changes

- @substrat-run/contracts@0.192.0

## 0.12.11

### Patch Changes

- @substrat-run/contracts@0.191.0

## 0.12.10

### Patch Changes

- Updated dependencies [e2a6b1f]
  - @substrat-run/contracts@0.190.2

## 0.12.9

### Patch Changes

- Updated dependencies [c9db03c]
- Updated dependencies [f0dd3fe]
- Updated dependencies [3c0c8e8]
  - @substrat-run/contracts@0.190.1

## 0.12.8

### Patch Changes

- Updated dependencies [de51bee]
  - @substrat-run/contracts@0.190.0

## 0.12.7

### Patch Changes

- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/contracts@0.189.0

## 0.12.6

### Patch Changes

- Updated dependencies [da48705]
  - @substrat-run/contracts@0.188.0

## 0.12.5

### Patch Changes

- Updated dependencies [c31c3d6]
  - @substrat-run/contracts@0.187.0

## 0.12.4

### Patch Changes

- Updated dependencies [589ae99]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0

## 0.12.3

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0

## 0.12.2

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0

## 0.12.1

### Patch Changes

- Updated dependencies [aa567d3]
  - @substrat-run/contracts@0.183.0

## 0.12.0

### Minor Changes

- 6b1a031: A generated client's paged reads now take the platform's `limit`, `order` and `sort` parameters, with `sort` typed as the read's declared sortable columns.

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0

## 0.11.11

### Patch Changes

- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0

## 0.11.10

### Patch Changes

- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0

## 0.11.9

### Patch Changes

- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0

## 0.11.8

### Patch Changes

- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0

## 0.11.7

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

## 0.11.6

### Patch Changes

- Updated dependencies [74b0e7a]
- Updated dependencies [1e8abe0]
- Updated dependencies [3630807]
- Updated dependencies [e1ce6d8]
- Updated dependencies [ab8f9c2]
- Updated dependencies [8d5d1a2]
- Updated dependencies [be155c1]
  - @substrat-run/contracts@0.176.0

## 0.11.5

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0

## 0.11.4

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0

## 0.11.3

### Patch Changes

- @substrat-run/contracts@0.173.0

## 0.11.2

### Patch Changes

- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
  - @substrat-run/contracts@0.172.0

## 0.11.1

### Patch Changes

- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0

## 0.11.0

### Minor Changes

- f0e000d: A declared route (`defineRoutes`) can name `responseHeaders`. Its generated client method then answers `{ body, headers }`, and `headers` holds only the headers it names. A GET route's input field declared as an array is read by `mountRoutes` from every repeat of its query key, with each value coerced like the array's element. The generated client sends such a field once per value. A client whose routes declare neither gets the same output as before. Every generated client now answers a failed response whose body is not JSON (an HTML error page from a proxy, say) with an `ApiError` carrying its status, where it used to throw a `SyntaxError`.

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0

## 0.10.26

### Patch Changes

- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/contracts@0.169.0

## 0.10.25

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0

## 0.10.24

### Patch Changes

- @substrat-run/contracts@0.167.1

## 0.10.23

### Patch Changes

- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0

## 0.10.22

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0

## 0.10.21

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0

## 0.10.20

### Patch Changes

- Updated dependencies [170078f]
- Updated dependencies [3225234]
- Updated dependencies [0b19237]
- Updated dependencies [1e5a5af]
  - @substrat-run/contracts@0.164.0

## 0.10.19

### Patch Changes

- Updated dependencies [2eedfee]
  - @substrat-run/contracts@0.163.0

## 0.10.18

### Patch Changes

- Updated dependencies [7d71f13]
  - @substrat-run/contracts@0.162.0

## 0.10.17

### Patch Changes

- Updated dependencies [7d34c2c]
- Updated dependencies [8bb7be5]
- Updated dependencies [81a07aa]
- Updated dependencies [14ce171]
  - @substrat-run/contracts@0.161.0

## 0.10.16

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

## 0.10.15

### Patch Changes

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0

## 0.10.14

### Patch Changes

- @substrat-run/contracts@0.158.0

## 0.10.13

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0

## 0.10.12

### Patch Changes

- Updated dependencies [c5052f9]
- Updated dependencies [1344288]
  - @substrat-run/contracts@0.156.0

## 0.10.11

### Patch Changes

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
  - @substrat-run/contracts@0.155.0

## 0.10.10

### Patch Changes

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0

## 0.10.9

### Patch Changes

- @substrat-run/contracts@0.153.0

## 0.10.8

### Patch Changes

- Updated dependencies [482e9b7]
  - @substrat-run/contracts@0.152.0

## 0.10.7

### Patch Changes

- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
  - @substrat-run/contracts@0.151.0

## 0.10.6

### Patch Changes

- Updated dependencies [52cc41f]
- Updated dependencies [9024575]
- Updated dependencies [5f77e74]
  - @substrat-run/contracts@0.150.0

## 0.10.5

### Patch Changes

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

## 0.10.4

### Patch Changes

- Updated dependencies [ad3ca19]
- Updated dependencies [c4a0352]
- Updated dependencies [f855218]
- Updated dependencies [a8b0842]
- Updated dependencies [00253e0]
- Updated dependencies [a9cbb6d]
- Updated dependencies [1bf5425]
  - @substrat-run/contracts@0.148.0

## 0.10.3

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
  - @substrat-run/contracts@0.147.0

## 0.10.2

### Patch Changes

- Updated dependencies [381f120]
- Updated dependencies [a55d75e]
- Updated dependencies [56b0af0]
  - @substrat-run/contracts@0.146.0

## 0.10.1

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

## 0.10.0

### Minor Changes

- f84eb3a: A declared HTTP surface for routes whose handlers are host code rather than operations (#2170). `defineRoutes` in `@substrat-run/contracts` declares each route's method, path, input and output in the shape an operation uses, with the same compile-time check that every `{var}` in a path names an input field, and `RouteImpl<typeof routes, Ctx>` is the handler map it requires: a route with no handler, a handler with no route, or a return the declared output would not accept is a compile error. `mountRoutes` in `@substrat-run/vertical-host` mounts the set under a base path that may carry parameters of its own. It resolves a per-request context first, so a caller with no session is refused before their input is read, then types the query string by the declared shape, refuses an input the declaration does not accept with a 400, and parses the handler's answer on the way out, so the response carries exactly the declared fields and a handler answering outside them is a 500 naming the route. `@substrat-run/model-emit`'s client config no longer requires an `entities` bag, so a route set with nothing stored of its own can have its browser client generated.

  The dashboard's findings routes are the first on it. They now live at `/api/teams/{teamId}/findings…` and answer for the team their URL names, not the team in the `sb_team` cookie. The cookie is shared by every tab, so a tab showing one team could read another team's findings after a second tab switched. A team the caller is not in is a 404 rather than their own team.

### Patch Changes

- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
  - @substrat-run/contracts@0.144.0

## 0.9.38

### Patch Changes

- Updated dependencies [e55e06c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [dfb653b]
- Updated dependencies [6c44d57]
- Updated dependencies [9454e61]
  - @substrat-run/contracts@0.143.0

## 0.9.37

### Patch Changes

- Updated dependencies [6a81de3]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0

## 0.9.36

### Patch Changes

- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
  - @substrat-run/contracts@0.141.0

## 0.9.35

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

## 0.9.34

### Patch Changes

- Updated dependencies [2a505df]
- Updated dependencies [ec25a00]
- Updated dependencies [4a14c92]
- Updated dependencies [48bf765]
  - @substrat-run/contracts@0.139.0

## 0.9.33

### Patch Changes

- Updated dependencies [d08b9b1]
- Updated dependencies [f33b1c3]
- Updated dependencies [bc6cc57]
- Updated dependencies [921dfa3]
  - @substrat-run/contracts@0.138.0

## 0.9.32

### Patch Changes

- Updated dependencies [7559e1a]
- Updated dependencies [21055d5]
- Updated dependencies [1c411fc]
- Updated dependencies [fcb587d]
  - @substrat-run/contracts@0.137.0

## 0.9.31

### Patch Changes

- Updated dependencies [fb1f624]
- Updated dependencies [4964eb8]
- Updated dependencies [b9b3b82]
- Updated dependencies [3ed9e9d]
- Updated dependencies [cdf32ab]
- Updated dependencies [7a28aea]
- Updated dependencies [7418e7e]
- Updated dependencies [18069f9]
  - @substrat-run/contracts@0.136.0

## 0.9.30

### Patch Changes

- d30d9fb: `planMigration` reads each column's `CHECK` and refuses a `z.enum` whose values changed, instead of reporting `up-to-date`. SQLite cannot alter a `CHECK` in place, so a widened enum used to plan as up to date while every scope built from the journal refused the new value at runtime; a narrowed one went on accepting a value the model no longer allows. Values compare as a set, so reordering is not a change, and a hand-written `CHECK` the model cannot declare is left alone. The refusal names what a table rebuild must re-create: indexes (including the kernel's derived list indexes), triggers (including search-index triggers), and foreign keys referencing the table. New exports: `journalChecks`, `columnChecks`, `normaliseSql`.
- Updated dependencies [1dca2da]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/contracts@0.135.0

## 0.9.29

### Patch Changes

- Updated dependencies [4347933]
  - @substrat-run/contracts@0.134.0

## 0.9.28

### Patch Changes

- Updated dependencies [a08c42e]
  - @substrat-run/contracts@0.133.0

## 0.9.27

### Patch Changes

- @substrat-run/contracts@0.132.1

## 0.9.26

### Patch Changes

- @substrat-run/contracts@0.132.0

## 0.9.25

### Patch Changes

- Updated dependencies [012b2c8]
  - @substrat-run/contracts@0.131.0

## 0.9.24

### Patch Changes

- @substrat-run/contracts@0.130.1

## 0.9.23

### Patch Changes

- Updated dependencies [b53ecff]
- Updated dependencies [8236531]
  - @substrat-run/contracts@0.130.0

## 0.9.22

### Patch Changes

- 6f532ef: A scope's dump and restore no longer skip a table whose name merely looks like SQLite's reserved `sqlite_` prefix. The filter read `name NOT LIKE 'sqlite_%'`, where `_` matches any character, so a table called `sqlitedata` or `sqlite1` was left out of the export and survived a restore's drop sweep. It now reads `NOT GLOB 'sqlite_*'`, which matches the prefix literally. The directory dump and the CLI's scope read had the same filter.
- Updated dependencies [b213bfc]
  - @substrat-run/contracts@0.129.0

## 0.9.21

### Patch Changes

- Updated dependencies [260fb5a]
- Updated dependencies [4ba2a52]
- Updated dependencies [f79e8ba]
- Updated dependencies [ba75c81]
  - @substrat-run/contracts@0.128.0

## 0.9.20

### Patch Changes

- @substrat-run/contracts@0.127.0

## 0.9.19

### Patch Changes

- Updated dependencies [6d57761]
- Updated dependencies [c78e713]
- Updated dependencies [e1526a0]
  - @substrat-run/contracts@0.126.0

## 0.9.18

### Patch Changes

- Updated dependencies [e8d4860]
  - @substrat-run/contracts@0.125.0

## 0.9.17

### Patch Changes

- Updated dependencies [02942e0]
- Updated dependencies [45421e8]
  - @substrat-run/contracts@0.124.0

## 0.9.16

### Patch Changes

- Updated dependencies [f56e9eb]
- Updated dependencies [6b3cb45]
- Updated dependencies [ae19d01]
- Updated dependencies [30b09c6]
  - @substrat-run/contracts@0.123.0

## 0.9.15

### Patch Changes

- @substrat-run/contracts@0.122.1

## 0.9.14

### Patch Changes

- Updated dependencies [0803833]
  - @substrat-run/contracts@0.122.0

## 0.9.13

### Patch Changes

- Updated dependencies [a235648]
- Updated dependencies [6fc9950]
- Updated dependencies [48fea30]
- Updated dependencies [45b927e]
  - @substrat-run/contracts@0.121.0

## 0.9.12

### Patch Changes

- @substrat-run/contracts@0.120.0

## 0.9.11

### Patch Changes

- Updated dependencies [bb10d6d]
- Updated dependencies [929ec09]
- Updated dependencies [a9cfc4a]
- Updated dependencies [2c65b67]
- Updated dependencies [8009cd1]
- Updated dependencies [b080e0f]
- Updated dependencies [e7113ea]
  - @substrat-run/contracts@0.119.0

## 0.9.10

### Patch Changes

- Updated dependencies [030fafd]
- Updated dependencies [56a931b]
- Updated dependencies [429cc84]
  - @substrat-run/contracts@0.118.0

## 0.9.9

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

## 0.9.8

### Patch Changes

- Updated dependencies [e22db55]
- Updated dependencies [a67c59b]
- Updated dependencies [45d2f15]
- Updated dependencies [e99332e]
  - @substrat-run/contracts@0.116.0

## 0.9.7

### Patch Changes

- Updated dependencies [1a6fe4d]
  - @substrat-run/contracts@0.115.0

## 0.9.6

### Patch Changes

- Updated dependencies [f58aa74]
  - @substrat-run/contracts@0.114.0

## 0.9.5

### Patch Changes

- Updated dependencies [c146761]
- Updated dependencies [c3c92e9]
- Updated dependencies [2fc7187]
- Updated dependencies [7e6f925]
  - @substrat-run/contracts@0.113.0

## 0.9.4

### Patch Changes

- Updated dependencies [c697b15]
- Updated dependencies [db6a96f]
- Updated dependencies [221f94a]
  - @substrat-run/contracts@0.112.0

## 0.9.3

### Patch Changes

- Updated dependencies [f08bfc4]
- Updated dependencies [aaafae3]
- Updated dependencies [1b2506c]
  - @substrat-run/contracts@0.111.0

## 0.9.2

### Patch Changes

- Updated dependencies [a195037]
- Updated dependencies [8758949]
- Updated dependencies [d05689d]
- Updated dependencies [0257dbd]
- Updated dependencies [cb88aa1]
  - @substrat-run/contracts@0.110.0

## 0.9.1

### Patch Changes

- Updated dependencies [7aa3ea5]
- Updated dependencies [1e175ce]
  - @substrat-run/contracts@0.109.0

## 0.9.0

### Minor Changes

- 8cc077a: `planMigration` stops assuming a vertical has one journal.

  A vertical composed of surfaces ships one concatenated migration list built from several
  journals, and the kernel runs it in the order it is handed — it never sorts by version. So
  which journal an entry goes into is the execution order, and the counter belongs to the
  vertical, not to any one journal. `planMigration(entities, journal, { journals, surface })`
  says that: the applied schema is read across every journal in the set (a table another
  surface created is no longer diffed as missing), the next version is the highest seen
  anywhere plus one (the count is not the number, and re-minting a version another surface
  holds is a boot failure), and a plan that creates a table is refused unless `surface` names
  one of the journals — a `parents` edge emits a `REFERENCES`, and SQLite will create a child
  before its parent without complaining.

  `parseJournal(raw, { surface })` reads a journal as one of a set: a shared counter puts gaps
  in each of them, so position can no longer derive the counter, but a surface's journal must
  still climb and never repeat. Two entries numbered `0010` in one surface is still the bad
  merge it always was; `0010` in two surfaces parses.

  Both options are optional and both defaults are today's behaviour, so a single-surface
  vertical calls this exactly as it did and gets the same answer.

### Patch Changes

- Updated dependencies [5cf7ae4]
- Updated dependencies [44b53e4]
  - @substrat-run/contracts@0.108.0

## 0.8.24

### Patch Changes

- Updated dependencies [4a6c4c3]
  - @substrat-run/contracts@0.107.0

## 0.8.23

### Patch Changes

- @substrat-run/contracts@0.106.0

## 0.8.22

### Patch Changes

- @substrat-run/contracts@0.105.0

## 0.8.21

### Patch Changes

- Updated dependencies [dd999a9]
  - @substrat-run/contracts@0.104.0

## 0.8.20

### Patch Changes

- Updated dependencies [dc9995c]
- Updated dependencies [adf6bfb]
  - @substrat-run/contracts@0.103.0

## 0.8.19

### Patch Changes

- Updated dependencies [e7115b2]
- Updated dependencies [3e67ebe]
  - @substrat-run/contracts@0.102.0

## 0.8.18

### Patch Changes

- Updated dependencies [b61c4d5]
- Updated dependencies [306b893]
  - @substrat-run/contracts@0.101.0

## 0.8.17

### Patch Changes

- Updated dependencies [0cd3055]
- Updated dependencies [4b159da]
- Updated dependencies [d1a5a58]
- Updated dependencies [8912fb8]
- Updated dependencies [6b3e466]
  - @substrat-run/contracts@0.100.0

## 0.8.16

### Patch Changes

- Updated dependencies [e398034]
- Updated dependencies [28a82c0]
- Updated dependencies [d124e9a]
- Updated dependencies [8e29866]
- Updated dependencies [02793d9]
  - @substrat-run/contracts@0.99.0

## 0.8.15

### Patch Changes

- Updated dependencies [551d0cf]
  - @substrat-run/contracts@0.98.1

## 0.8.14

### Patch Changes

- Updated dependencies [05de166]
- Updated dependencies [07203fb]
  - @substrat-run/contracts@0.98.0

## 0.8.13

### Patch Changes

- Updated dependencies [9fcfebc]
  - @substrat-run/contracts@0.97.0

## 0.8.12

### Patch Changes

- Updated dependencies [db5a3da]
  - @substrat-run/contracts@0.96.0

## 0.8.11

### Patch Changes

- Updated dependencies [d9ab34d]
  - @substrat-run/contracts@0.95.1

## 0.8.10

### Patch Changes

- Updated dependencies [f065a84]
- Updated dependencies [7bf77df]
  - @substrat-run/contracts@0.95.0

## 0.8.9

### Patch Changes

- Updated dependencies [692cb92]
- Updated dependencies [c9f3bac]
- Updated dependencies [e6dbb7b]
- Updated dependencies [568ba88]
- Updated dependencies [35147a9]
  - @substrat-run/contracts@0.94.0

## 0.8.8

### Patch Changes

- Updated dependencies [722c2cc]
- Updated dependencies [df4ffd1]
  - @substrat-run/contracts@0.93.0

## 0.8.7

### Patch Changes

- @substrat-run/contracts@0.92.1

## 0.8.6

### Patch Changes

- Updated dependencies [7843c4f]
  - @substrat-run/contracts@0.92.0

## 0.8.5

### Patch Changes

- @substrat-run/contracts@0.91.1

## 0.8.4

### Patch Changes

- Updated dependencies [75bd27c]
  - @substrat-run/contracts@0.91.0

## 0.8.3

### Patch Changes

- Updated dependencies [7b50231]
  - @substrat-run/contracts@0.90.1

## 0.8.2

### Patch Changes

- Updated dependencies [ec1f8e8]
- Updated dependencies [3561f7f]
  - @substrat-run/contracts@0.90.0

## 0.8.1

### Patch Changes

- Updated dependencies [c601b68]
- Updated dependencies [2352a3b]
- Updated dependencies [4f612fc]
  - @substrat-run/contracts@0.89.0

## 0.8.0

### Minor Changes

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
- Updated dependencies [6d71731]
- Updated dependencies [1c1f23c]
- Updated dependencies [b3c362d]
  - @substrat-run/contracts@0.88.0

## 0.7.3

### Patch Changes

- Updated dependencies [b2dac1e]
  - @substrat-run/contracts@0.87.0

## 0.7.2

### Patch Changes

- @substrat-run/contracts@0.86.0

## 0.7.1

### Patch Changes

- @substrat-run/contracts@0.85.0

## 0.7.0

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

### Patch Changes

- Updated dependencies [716a9df]
- Updated dependencies [5b7fbc0]
- Updated dependencies [946dd47]
  - @substrat-run/contracts@0.84.0

## 0.6.0

### Minor Changes

- 4f65106: A vertical's browser client is emitted from its model, and a generated file carries a gate.

  `demos/todo/app/src/api.ts` was 91 hand-written lines, and every fact in it already
  existed in `spec/model.ts`: the `List`/`Item`/`Share` interfaces are the entities'
  `fields`, the paths and methods are the `http` blocks, the request bodies are the `input`
  schemas. It was a second description of a declared thing — the defect this repo already
  refuses for the route table (`mountOperations`), the OpenAPI document (`lint:api`), the
  permission surface (`lint:permissions`) and the migrations.

  It drifted the way a second description does. #811 declared `todo/list-items` paged and
  #827 added two search reads; the client learned about neither, so the app rendered the
  first twenty items of a list as though that were the list, and shipped no search at all.
  Nothing was red, and nothing could be — there was no gate over a file a person maintained
  by remembering to.

  ## `renderClient` in `@substrat-run/model-emit`, `tools/client-emit.mts` around it

  The printer lives in the package because that is already the package's job — build-time
  tooling over a Substrat model, where `emitTables` turns entities into DDL. The tool keeps
  the sweep and the IO.

  The split is what makes it testable, and it needed to be. `--check` re-emits and compares,
  so it catches a client that fell BEHIND its model; it cannot catch a printer that has been
  confidently mis-spelling `z.array(z.union([...]))` since the day it was written — the
  emitted file and the re-emitted file agree perfectly, and both are wrong. 118 tests now
  assert exact strings for optionality (`a?: T`, never `a?: T | undefined`), parenthesised
  unions inside arrays, brands, pipes, discriminated unions, identity naming, every refusal,
  and a rendered client end to end.

  ## Opting in (`pnpm lint:client`)

  A vertical opts in from its `package.json`, naming its model and where the client lands.
  The output is **standalone TypeScript with no imports at all**. That is not tidiness: the
  app is a separate Vite package that depends on neither `@substrat-run/contracts` nor zod
  and must keep depending on neither, and a checked-in artifact that re-exports its meaning
  from another package is not reviewable in a diff.

  Types are matched **by identity** — `output: todoEntities.item.fields` is the same object,
  so it prints as `Item`, while an inline shape that happens to match an entity stays inline.
  A schema the printer cannot spell is exit 2 naming the operation and the field, never a
  silent `unknown`: a generated client that degrades to `any` is worse than the hand-written
  one it replaced, because the green light is now mechanical.

  It owns the paged wire shape once, so no SPA re-derives it — a `Page` reassembled from the
  entries body plus `Link` / `X-Total-Count` (#829), and `follow(next)` which re-bases the
  link's path onto whatever the client was configured to talk to.

  **The source may be a `defineOperations` bag or an `ApiCatalog`.** They carry the same five
  fields the emitter reads (`summary`, `input`, `output`, `http`, `paged`), so a vertical that
  documents its API already has most of what this needs; what it lacks is `output` and `http`
  per operation, not a migration.

  ## Three verticals

  |           | hand-maintained | now | removed |
  | --------- | --------------- | --- | ------- |
  | todo      | 91              | 33  | −58     |
  | callout   | 305             | 203 | −102    |
  | handlebar | 234             | 131 | −103    |

  What survives is only what no model declares: which principal a request carries, the error
  envelope each vertical picked in its own `app.onError`, the dev harness's `/cast`, and the
  handful of operations left deliberately unbound because they take an entity-agnostic
  `entityType` — binding `callout/timeline` or `protocol/list-for-entity` to a URL would let
  a caller name any entity at all.

  Callout and Handlebar compose three engines each, which the emitter reads as further
  operation bags (`defineEngineRoutes` returns the same objects with `http` attached). A
  composed engine keeps its prefix — `workorderGet` / `protocolGet` / `invoicingGet`, because
  three engines each declare `get` and renaming an engine's operation to suit a vertical's
  client is not a thing a vertical may do.

  ## What generating them found

  - **A live drift.** `bike-shop/price-list` declared `GET /price-list`; the server has always
    served `/prices`. Handlebar mounts by hand, so nothing checked, and the declaration was
    decorative. A client generated from it would have 404'd on its first request.
  - **Two latent runtime bugs**, both caught by the compiler because the generated type is the
    engine's real one. `ProtocolDetail.content` is a union — checklist **or** document — and
    both apps' hand-written interfaces declared only the checklist arm, so a document protocol
    would have thrown on `.sections` of undefined. `underlagLine.source_id` is nullable, and
    Handlebar's invoicing view linked through it unconditionally.
  - **Ten operations declared without an `http` block** (four in Callout, six in Handlebar),
    so each SPA hand-wrote calls to routes the vertical already served. Binding them is also
    what let both route tables become derived below; each new path was verified against the
    one the hand-written table served before it was replaced.
  - **A name shadow.** Callout and `engine-protocol` both export `instantiateProtocolInput`
    with different shapes. Harmless, but it is why the emitter resolves each configured export
    individually and refuses only a name it was actually asked for.

  ## Generated files carry three marks, or they are not generated

  CLAUDE.md now states it: the `.generated.ts` suffix, a header naming the producer and the
  source, and a `--check` re-emit in CI. Only the third enforces anything — "do not edit" is a
  request.

  `demos/todo/src/migrations.ts` becomes `src/migrations.generated.ts`, and the rename was the
  smaller half. `emit:migrations --check` only ever asked whether the JOURNAL was behind the
  model; it never asked whether the module still matched the journal, and it re-rendered the
  module only on the run that appended an entry. A hand-edit to shipped SQL therefore passed
  every check in the repo. It now re-renders every run and diffs.

  New CI steps: `pnpm lint:client --check` and `pnpm lint:migrations --check`.

  One exception is stated rather than hidden: a file generated from a REMOTE source cannot be
  re-emitted hermetically, so `rate-card.generated.ts` (models.dev) and `packages/psl/src/data.ts`
  (the public suffix list) carry the suffix and header plus a `GENERATED_AT` stamp instead of a
  gate. An in-repo source with no gate is a defect, not a style.

  ## Both hand-written route tables go too

  Callout's `src/routes.ts` (180 → 102) and Handlebar's route block in `src/server.ts`
  (129 lines → a `mountOperations` call) were the other half of the same duplication: every
  line restated a method and a path the operations already declare. The comments they had
  accumulated are the argument against them — one explaining that `/customers/search` must be
  registered before any `/customers/:id` route or Hono answers it with `id: 'search'`, another
  explaining that `limit` arrives as a string and must be coerced because the operation
  declares a number. Both are real, and `mountOperations` derives both from the same
  declarations (#785). A hand-written table has to remember.

  What stays hand-written in each is the two routes that supply a CONSTANT — `timeline` and
  `protocol/list-for-entity` both take an entity-agnostic `entityType`, and binding either
  would let a caller read the timeline, or the protocols, of anything in the scope.

  Callout's route-parity test is rewritten rather than kept. It existed to prove the
  derivation matched the hand-written table so the table could be replaced; now that
  `routes.ts` IS the derivation, that assertion is one thing equalling itself, and a test that
  cannot fail is worse than no test because it still reads like coverage. What replaces it is
  the part that was never tautological: the declared surface pinned as an exact list, the two
  exceptions still being served, and the static-before-parameter ordering.

  **One deliberate behaviour change.** Handlebar's pickup refusal now answers **409**, not 400. The engine declares that error's taxonomy code (#113) and `mountOperations` honours it;
  Handlebar's hand-written `onError` could not see the code and flattened everything
  unrecognised to 400. Both apps' `onError` now converts the mount's `HTTPException` back into
  their own `{ error }` body — Callout's previously returned `err.getResponse()`, whose body is
  Hono's, not `{ error }`, which the SPA reads off every failure.

  ## Verified

  Each client was driven against its own running server, not just typechecked: todo walks a
  45-item list across three pages with a correct total; Callout runs an order from creation
  through protocol sign to invoicing and refuses a portal user's write with a typed 403;
  Handlebar's pickup rule holds — `closeRepair` is refused until the customer counter-signs the
  tillståndsrapport, and succeeds after. Both were driven again after their route tables became
  derived: same lifecycle, same 403/404/400 envelopes, the `z.literal('workorder')` pin still
  holding against a caller who sends `entityType: 'customer'`, and `/customers/search` still
  reached rather than swallowed by its parameter sibling.

### Patch Changes

- Updated dependencies [ca3377d]
  - @substrat-run/contracts@0.83.0

## 0.5.3

### Patch Changes

- Updated dependencies [885ccf8]
- Updated dependencies [31ab573]
  - @substrat-run/contracts@0.82.0

## 0.5.2

### Patch Changes

- Updated dependencies [9cfb99d]
  - @substrat-run/contracts@0.81.0

## 0.5.1

### Patch Changes

- Updated dependencies [83b0ca3]
  - @substrat-run/contracts@0.80.0

## 0.5.0

### Minor Changes

- 331f91b: The journal readers replay the journal instead of parsing it.

  `journalColumns`, `journalUniques` and `journalPrimaryKeys` now run the journal into a
  throwaway in-memory SQLite and read the schema back through `PRAGMA table_info`,
  `index_list` and `index_info`. Same three signatures, same answers, no parser.

  **Why, rather than another patch.** The previous change fixed seven ways a regex over SQL
  text read a journal wrongly — several columns on a line, a one-line `CREATE TABLE`, a
  `) STRICT;` suffix, a wrapped `PRIMARY KEY (` list, a quoted identifier, a comma in a
  literal, the word UNIQUE in a comment. Finding those took ten minutes of probing, which is
  the argument: a parser over a language it does not implement has no bottom, and each fix
  is a patch against the next spelling. SQLite already implements SQLite.

  **What it removes.** `journal.ts` goes from 388 lines to 82. The `RENAME TO` /
  `RENAME COLUMN` / `DROP TABLE` replay loops — written out three times, once per reader, and
  each a re-implementation of what the database does for free — are gone, along with the
  constraint-rewriting-on-rename special case that had to be verified against a real database
  to be written at all. A table rebuild (`create _new`, copy, drop, rename) is followed
  because SQLite follows it.

  **What it adds.**

  - A journal whose schema statements do not apply now **throws**, naming the statement.
    The old readers answered anyway, which is how a broken migration passes a parity test.
    The first time it ran it caught an invalid fixture written for the previous change: a
    partial index over a column the table did not have, which the parser had accepted.
  - `readSchema` and `statements` are exported for a tool that wants the schema itself.
  - Only schema statements are replayed. A journal's `INSERT`s change no schema, and skipping
    them is what lets a vertical's journal be read alone when it hands data to an engine whose
    tables live in a different journal (decision 28's extraction handoff). Foreign keys stay
    off, so a `REFERENCES` across journals is created rather than refused.

  **Node 22.5+**, via the `node:sqlite` builtin — no new dependency. Not a new restriction in
  practice: this package is a devDependency in all 13 of its dependents, no `src/` file
  imports it, and the builder runs its gates as shell commands in a container. Declared as an
  `engines` floor.

  All 83 tests pass, 77 of them unchanged from before the rewrite — which is the equivalence
  proof, since they are the same assertions against an entirely different implementation.

### Patch Changes

- 3bf2f2f: The journal readers read SQL, not lines (#807).

  `journalColumns`, `journalPrimaryKeys` and `journalUniques` split a `CREATE TABLE` body on
  newlines and took the first word of each. So a journal that put two columns on one line
  reported one of them — the same table, reformatted, produced a different schema. A field
  report measured it: 63 entities, 38 shipped journal entries, **64 `planMigration` refusals,
  none of which was the model being wrong.** Reformatting the journal to one column per line
  fixed 60 of them, which is the tell: whitespace is not semantics, and history is the one
  thing an append-only journal may not rewrite to satisfy a parser.

  The body is now found by scanning to the paren that **matches** the opening one, and split
  on **top-level commas**, with string literals and `--` / `/* */` comments skipped. That one
  change carries the whole family:

  - several columns on one line, and a `CREATE TABLE` written entirely on one line;
  - a `) STRICT;` or `) WITHOUT ROWID;` suffix;
  - a `PRIMARY KEY (` whose column list wraps over lines;
  - a quoted `"order"` identifier;
  - a comma inside a string literal, and a paren inside a `CHECK`.

  **The two that were dangerous rather than annoying.** A `CREATE TABLE` on one line was not
  refused, it was _invisible_ — so `planMigration` read the table as new and emitted a second
  `CREATE TABLE` for a table that already existed. A wrong migration, generated silently. And
  the word UNIQUE inside a comment was read as a real constraint, which is the inverse: the
  planner reporting "up to date" over a guarantee nothing enforces.

  **`journalUniques` reads all three spellings.** It read only table-level `UNIQUE (b)`;
  column-level `b TEXT UNIQUE` and `CREATE UNIQUE INDEX … ON t (b)` are the same constraint
  by a different route, and both appear in real journals. A partial index
  (`… WHERE deleted_at IS NULL`) is deliberately still not read — it constrains a subset of
  the rows, so treating it as a whole-table key would claim what the database does not.

  That one was not only the field report's problem. Cross-checking every journal in this repo
  against a real SQLite found **13 uniqueness rules the planner could not see** — in
  `workorder`, `invoicing`, `shop`, `rally`, `callout`, `meridian` and `handlebar`, all of
  them spelled column-level. All 83 tables now agree with the database on columns, primary
  key and uniqueness, with zero mismatches.

  The reporter's four cases ship as fixtures, alongside the five the same cause turned out to
  have. A successor will replace the parser outright by replaying the journal into an
  in-memory SQLite and reading the schema back through `pragma_table_info` — ten minutes of
  probing found five new spellings, and a regex over SQL text has no bottom.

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

## 0.4.1

### Patch Changes

- 7b8ccfc: A foreign key points at the parent's own key, not an assumed `id`.

  `columnsOf` emitted `REFERENCES <table>(id)`. That was correct only while every
  entity was keyed by `id` — which `primaryKey` (#804, shipped in 0.4.0) stopped
  being true. A parent edge to a side table now emits a reference to a column that
  does not exist:

  ```sql
  CREATE TABLE vertical_workorder_ext (
    workorder_id TEXT PRIMARY KEY NOT NULL,   -- no `id` anywhere
    note TEXT
  );
  CREATE TABLE vertical_ext_line (
    id TEXT PRIMARY KEY NOT NULL,
    workorder_ext_id TEXT NOT NULL REFERENCES vertical_workorder_ext(id),   -- wrong
    text TEXT NOT NULL
  );
  ```

  **And nothing catches it until data moves.** SQLite does not validate a foreign
  key target at `CREATE TABLE`, so the DDL parses, the model compiles, and a
  parity check comparing column sets passes. Then every valid child row is
  rejected at INSERT with `foreign key mismatch` — not the dangling ones, all of
  them.

  The reference now names the parent's actual key column. A single column pointed
  at a **composite**-keyed parent is refused at emit — SQL needs a table-level
  `FOREIGN KEY (a, b) REFERENCES t(x, y)` for that, and the model has no notation
  saying which local column maps to which, so inventing one would be guessing.

  Found by running the emitted DDL against a real database rather than asserting
  on the string, which is worth doing here generally: the same run confirmed that
  a composite primary key's `NOT NULL` is load-bearing, because SQLite does not
  imply it — a non-INTEGER `PRIMARY KEY` accepts NULLs, composite included.

- Updated dependencies [d3c6d31]
  - @substrat-run/contracts@0.78.0

## 0.4.0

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

### Patch Changes

- Updated dependencies [cbc4538]
  - @substrat-run/contracts@0.77.0

## 0.3.3

### Patch Changes

- @substrat-run/contracts@0.76.0

## 0.3.2

### Patch Changes

- @substrat-run/contracts@0.75.0

## 0.3.1

### Patch Changes

- Updated dependencies [f8bf35e]
  - @substrat-run/contracts@0.74.0

## 0.3.0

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

### Patch Changes

- Updated dependencies [3b8533d]
  - @substrat-run/contracts@0.73.0

## 0.2.0

### Minor Changes

- f869541: `planMigration` — the migration journal, derived. Nobody writes the version
  number.

  `emitTables` could only ever say "here is the current shape as one CREATE",
  which is right before an app has data and wrong the moment it does: re-emitting
  would rewrite a shipped entry. That made it a parity check rather than a source,
  and it is why a real app with production data could not adopt generation.

  The model states the current shape; the journal states what has been applied.
  `planMigration` reconstructs the second from the journal itself, diffs against
  the first, and appends **exactly one** entry with a derived, position-checked
  counter. Declaring a version declares a fact the diff already knows — and
  hand-numbering has failed in practice: a production journal ships two entries
  numbered 0010 because two people numbered by hand in two branches. Two branches
  generating `0003` now collide in `journal.json`, which is the correct signal on
  an append-only ordered list; resolution is mechanical.

  **It refuses rather than guesses.** A dropped table, a dropped column (a diff
  cannot tell a rename from a drop-plus-add, and guessing wrong loses the data),
  and a required column with no default added to a table that may already hold
  rows — SQLite cannot add one, and pretending otherwise breaks on real data. Each
  refusal names the decision it is deferring to a human.

  Also exports `columnsOf` and `uniqueConstraints`, shared with `emitTables` so a
  column added by `ALTER TABLE` renders exactly as a fresh `CREATE TABLE` would.
  That sharing caught a live defect: building a new table from a one-entity subset
  dropped every `REFERENCES` clause pointing outside it.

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

- 4e174cc: Two sharp edges in the entity vocabulary, both of which failed quietly.

  **`key` is a composite, not several uniques.** `key: ['list_id', 'principal']`
  means "one share per person per list" and now emits `UNIQUE (list_id, principal)`.
  It used to emit one UNIQUE per field — "a list may be shared once, ever" AND "a
  person may receive one share, ever" — two wrong constraints silently replacing
  the composite. Stricter than intended, so it failed closed rather than open, and
  nothing said so. Every declaration in the fleet was single-field, where the two
  readings agree, so nothing could reveal the difference until an app needed a
  composite. Closes #735.

  **`z.boolean()` is refused in a stored field.** It emitted INTEGER, correctly —
  and `EntityRow` then inferred `boolean`, a type SQLite can never return. Now it
  refuses and names the fix, including the asymmetry that makes it subtle:
  `z.boolean()` stays right for an operation's _input_, which crosses JSON. An app
  can take `done: z.boolean()` and store `done: z.number()`, and both are correct.
  Closes #737.

  **And a hole the first change exposed.** Adding a `key` to an entity whose table
  already exists is a schema change the planner could not see — it read columns,
  not constraints — so it reported "up to date" over a missing uniqueness
  guarantee, which is how a duplicate gets in. `journalUniques` reads constraints
  back out of a journal, and `planMigration` refuses a key it cannot apply, because
  SQLite cannot add one without rebuilding the table.

  That reader follows `RENAME COLUMN`, since SQLite rewrites the constraint along
  with the column — verified against a real database. And a key whose column is
  renamed by the _same plan_ is translated before comparison, or the planner would
  refuse the very change that fixes it.

### Patch Changes

- f869541: `emitTables` emits parent tables before child tables.

  Sorting by name alone put `todo_items` — which `REFERENCES todo_lists` — first.
  SQLite tolerates a forward reference; a stricter engine does not, and "it
  happened to work" is not a property to ship. Parents now precede children,
  alphabetical within a tier, so the output stays deterministic and diffable. A
  parent cycle is reported rather than silently truncated.

  Found by emitting a real journal for a vertical whose entities form a chain —
  the existing fixtures' tables happened to sort into a working order.

- Updated dependencies [f869541]
- Updated dependencies [19fb697]
- Updated dependencies [f869541]
- Updated dependencies [717600e]
- Updated dependencies [46b1cac]
- Updated dependencies [9208b4e]
  - @substrat-run/contracts@0.72.0

## 0.1.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [ce44df8]
- Updated dependencies [ce44df8]
  - @substrat-run/contracts@0.71.0
