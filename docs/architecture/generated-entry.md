---
status: building
layer: plan
description: An app's worker entry, emitted from its model and provision module, and what the hand-written entries do that it must cover.
---

# The generated worker entry

A deployed app's worker entry is the module `substrat push` names as `runtimeNeeds.entry`: it
exports the Durable Object classes and the Hono app the router dispatches to. Every app wrote
it by hand. [D-76](../decisions/D-076-a-generator-writes-typed-typescript-and-the-platform-refuses-a-release-whose-re-emitted-surface-differs-by-a-byte.md)
decides that it is generated instead, as the last link of the chain that already generates a
app's migrations, client and surface, and under the rules for generated files (#3378).

**What is built.** The renderer is `renderEntry` in `@substrat-run/model-emit`, beside
`renderClient`. The repo entry point is `tools/entry-emit.mts`, run as `pnpm lint:entry`, and CI
runs it with `--check`. An app opts in with `substrat.entry` in its `package.json`, and points
`runtimeNeeds.entry` at the file it writes (or, with no `runtimeNeeds`, its authored
`wrangler.jsonc`'s `main`). `demos/todo` is the first, with `src/worker.generated.ts`, and serves
one route of its own through it (a list as a Markdown file, below). The two deployed demos follow
(#3524). `demos/manyfold` has its sites selected in-app, and declares its sign-in options and its
routes beside the entry (`src/door.ts`, `src/entry-routes.ts`). `demos/meridian` signs in through
the door, and its generic invoke, its documented per-operation routes and its docs page are
declared routes (`src/door.ts`, `src/routes.ts`). `demos/ticket0`, the production support desk,
declares its service accounts (`services`), its sign-in options (`src/door.ts`) and its routes
(`harness/entry-routes.ts`: the widget, the sign-up pages, mail in and out, the live feeds and its
own invite flow), and serves the routes its hand-written entry served, in the same order. The
three demos that ran a node server with no worker entry at all follow (#3378). `demos/handlebar`
declared its repair timeline and protocol list (that demo has since been removed). `demos/tock` declares
its upload, profile and count-all routes, and keeps a delivered file in the scope's attachment
store instead of on disk. `demos/notes`, a plugin that takes its people from Todo, declares `people` and its
item-note routes (`src/entry-routes.ts`), and Todo, its master, keeps refresh tokens and calls it as
the signed-in person (below). The scaffold template runs on one too (below). No demo or platform app on this
shape writes its own entry now. Two pushed workers still do: the fixture
`examples/connector-callbacks`, until a release carries `connectors`, and `demos/auth-server`, an issuer
rather than an app on this shape.

**From outside the workspace.** The TEST fixtures under `examples/` that declare `substrat.entry` install
from npm outside the workspace, so `lint:entry` does not judge them. `lint:fixture-entries`
(`tools/fixture-entries.mjs`, CI's `fixture-entries` job) does: it copies each one out, installs its
lockfile and runs the `substrat entry --check` it pins, on a PR that changed a file under
`examples/` and in the nightly run. When PR
CI selects `packages/template-check`, its test suite (`packages/template-check/outside`) renders,
checks and serves a fresh scaffold's entry in a temporary directory with the CLI and model-emit
built from the checkout. After
each release and weekly, `tools/scaffold-check.mjs` scaffolds with the published `create-substrat`,
installs from npm and runs `substrat push --check`, which re-renders the entry with the model-emit the
project pins and refuses a stale one, so a model-emit release that would render it differently goes
red after the release rather than at the next push. `examples/external-vertical` used to be that app
and was removed once the scaffold check ran `push --check` itself.

**The scaffold template.** `create-substrat` writes a project's package.json from `packageJson(name)`
in `project-files.js`, so the template's `substrat.entry` is declared there: the three operation
bags `src/operations.ts` exports, the owner's role, the sample world, files, and
`src/entry-routes.ts`, which mounts the template's generic `POST /api/invoke` (`mountInvoke` in
`src/routes.ts`, which the node server mounts too). `tools/entry-emit.mts` reads the declaration
from that function, loads the modules from the copy `tools/template-sync.mjs` materializes in
`packages/template-check` (where `@substrat-run/*` resolves) and writes the entry into the template.
A scaffold pins `@substrat-run/model-emit`, so `substrat entry --check` in a new project renders
the same file: the header names `bikeshop`, which `create-substrat` replaces with the project's
name, as the CLI renders it from the package name. The gates that read the template's entry read
it from the same declaration.

**A builder studio build declares its entry late.** A build is laid down before its operations
and roles are decided, and a declaration names both, so the package.json it is laid with declares
none. The host writes it once a turn leaves `spec/model.ts` and `src/provision.ts` (#3591): the
operation bags the model exports, the role `OWNER_ROLE_KEY` names, the join when it takes
`{ displayName }`, the world, `src/entry-routes.ts` (`POST /api/invoke`, which the lay writes) and
`src/door.ts` when the build has one. From then on the declaration is the build's: the host re-emits
the entry from it after every turn with the toolchain's `substrat entry`, rendered by the model-emit
the project pins, and the builder's `entry` gate is `substrat entry --check`
(`packages/builder-workspace/src/entry.ts`). A studio project laid before that keeps the
`src/worker.ts` it was laid with, and the gates that read the declaration skip it.

The gates that read an entry read the declared one: boundary-lint's R10 (which `substrat push` runs),
`lint:invocation-log` and `lint:schedule-sweeper` follow `runtimeNeeds.entry`, and
`lint:host-permissions`, `lint:worker-node-imports` and `lint:worker-entry-exports` already did. They
stay, because they also judge the entries that are still written by hand.

`substrat push` does not refuse a hand-written entry by default: an app laid before the template
moved keeps its own. A push opts in to refusing one with `--require-generated-entry` (or
`SUBSTRAT_REQUIRE_GENERATED_ENTRY=1`, on `--check` too): a deployable tree, one with a deploy config
naming an entry, that declares no `substrat.entry` is then refused, with the remedy named
(`assertEntryGeneratedIfRequired` in the CLI's `entry.ts`). The platform build judges nothing of it
(#3525).

The platform entry (`tools/platform-entry-emit.mts`) stays in front of the generated one and is not
absorbed: the stamp, the envelope check and the supplied sweeper are the platform's, at the
platform's version. The generated entry is the app's, at the version it pinned.

## Opting in

```json
"substrat": {
  "permissions": "src/provision.ts",
  "entry": {
    "out": "src/worker.generated.ts",
    "model": "spec/model.ts",
    "operations": "todoOperations",
    "ownerRole": "admin",
    "join": "todo/join",
    "world": "src/world.ts",
    "document": "src/api.ts",
    "routes": "src/export-routes.ts",
    "door": "src/door.ts",
    "host": "src/host.ts",
    "services": "todo:services"
  },
  "runtimeNeeds": { "entry": "src/worker.generated.ts", "stores": [ … ] }
}
```

- `out`: the file written. It must end in `.generated.ts` and be the entry `substrat push` deploys:
  the declared `runtimeNeeds.entry`, or, for an app that keeps an authored `wrangler.jsonc` and
  declares no `runtimeNeeds` (meridian), that file's `main`. The gates that judge a deployed entry
  (R10, `lint:invocation-log`, `lint:schedule-sweeper`), `lint:entry` and `substrat entry` resolve
  it the same way, with `deployedEntryOf` from `@substrat-run/boundary-lint`.
- `model` and `operations`: where the declared operations are, as `substrat.client` names them.
  Both take lists. The routes are `mountOperations` over these, the derivation `routes.ts` uses.
- `ownerRole`: the role the owner seat takes. It must be one of the provision module's `ROLES`.
- `join` (optional): the operation a person's first arrival runs, with `{ displayName }`.
- `world` (optional): the module exporting `WORLD`, the sample a seeded preview holds.
- `document` (optional): the module exporting `API_DOCUMENT`, served at `/api/openapi.json` and
  rendered at `/api/docs`. With or without it, the entry hands the reference the modules its
  host registers (`permissions.modules`), so `/api/docs` offers the app's event contract
  beside the HTTP one, served at `/api/asyncapi.json` (#3691, `api-surface.md` §6).
- `attachments` (optional, `true`): the door serves and removes files at `/api/attachments/:id`.
- `routes` (optional): the module exporting `mountRoutes`, the app's HTTP routes of its own
  (below).
- `door` (optional): the module exporting `DOOR`, the app's own options for the door (below).
- `host` (optional): the module exporting `configureHost(host)`, called on every host the entry
  builds, after its modules are registered. It is for a declaration the host itself must carry
  wherever it is built (the request routes, the sweeper, the inline drain), such as a connector the
  app declares (`declareScriveConnector`). A route never gets the host; this is not a way to. Refused
  in an entry whose scopes and routes all run as facets, which runs none of the app's code in the script.
- `connectors` (optional, `true`): the entry mounts the providers the app defines itself, from the module
  `substrat.connectors` names for the push (`defineConnectors`, [vertical-connectors.md](vertical-connectors.md) §5.1).
  It hands the value to `mountPlatformSurface`, which serves the platform's calls into it, and routes the
  events the connectors declare on every host the entry builds (`declareConnectorEvents`), so `host` need
  not. It needs `@substrat-run/vertical-host` 0.164.0 or later, and an older one is refused by that number. In an entry whose scopes and routes all run as facets the script
  imports none of it: it holds each connector's provider and events as data (`declareConnectorRouting`), the code
  is packed into the routes facet's text, and each call runs in an isolate of its own
  ([vertical-connectors.md](vertical-connectors.md) §6.3). The app's source is the same either way.
- `mcpApps` (optional): the module exporting `mcpAppRoutes(c)`, this app's register of the apps a
  person reaches through its MCP endpoint, each `{ app, resource }` (#4532, D-96 step 6). It makes the
  app a master of the MCP chain: the entry hands `mountOperations` `mcp: { apps: door.mcpApps(mcpAppRoutes) }`,
  so `/api/mcp` lists `apps_search` and `apps_call`. The register is the app's own code, as it is for an
  entry written by hand; the door adds the token. For each app a call reaches, the door exchanges the
  bearer the person presented at this endpoint, at this install's own issuer and as its own client, for
  a token naming that app's resource (`personToken`, kept a minute per bearer and resource), and the call
  goes over the platform's MCP line. The bearer exchanged is the person's own at this MCP endpoint, from
  whichever MCP client holds it, as the team auth server's person exchange takes it: verified here, its
  audience this endpoint's MCP resource, no `act` (vertical-auth's `presentedMcpBearer`). A person signed
  in with a session cookie, a delegated caller and a bearer for another audience get no token, so that
  app answers unavailable. The install must be marked as signing in at the team's shared issuer
  (`substrat:auth:shared-issuer`), or its verifier knows no MCP resource and records no such bearer, and
  each target must delegate to this app on both `mcp` and `peer`. The master admits nobody and grants
  nothing: the target decides each call as it decides one made to it directly, and a delegated caller is
  offered neither tool. Refused in an entry whose scopes and routes all run as facets, since the register
  is code.
- `services` (optional): the key the app's service accounts are recorded under in the tenant's
  identity directory, one per role the provision module exports as `SERVICE_ROLES` (below). Fixed
  for the life of the app: a new key mints a second set and leaves the first holding its keys.
- `people` (optional): `{ "resolve": "<master>/resolve-person" }`, for an app that takes its
  people from another app of the tenant, its master (#3161, `docs/rfc/dependent-people.md`). The
  master and how long an answer is kept are the push's own `substrat.people` (`master`,
  `ttlSeconds`), so the entry and the deploy manifest read one declaration; this names only the
  master's resolve operation (`identity.person@1`). The entry hands the door `people`: a person
  signed in here is let in as the master answers, with the roles `rolesFromMaster` maps theirs to,
  and a call the master makes as a person is capped to the `delegations` the registered modules
  declare (`MODULES.flatMap((m) => m.manifest.delegations ?? [])`), so a narrowing lands with the
  version that declares it. `profile` names the master's profile operation (`<master>/person-profile`,
  K-63): the door keeps each person's name as the platform's copy, and the entry hands the read behind
  `ctx.personProfile` to the scope class, and to the supervisor where `scopes` has the entry export one.
  A dependent owns no people: it declares no `join`, and its `door`
  module can name no `invites`, `inviteLinks` or `members` (a compile error, below).
- `refreshTokens` (optional, `true`): the master's half. Each session keeps its refresh token in the
  tenant's identity directory, and sign-in asks for `offline_access`, so a route of the app's
  own can call another app as the signed-in person with `door.peerAs(c, vertical, operation,
  input)`. What that app lets the person do there is its own door's to decide: its declared
  `delegations` for this app on the `peer` channel, capped again by the token's scope.
- `delegations` is not a field. An app without `people` whose registered modules delegate to another
  app on the `peer` channel takes the calls that app makes for a person (D-96): the entry hands the
  door those declarations, and such a call reads as a person this app already knows and never writes.
  The door asks the caller which client it is, so that app must be a dependency (`substrat.dependencies`, folded into `calls`). An app that
  declares no such delegation gets the entry it had.
  The same holds for the `mcp` channel, on the door's own `mcpDelegations` option (#4532): an app
  without `people` whose registered modules delegate to another app on `mcp` (a delegation naming no
  channel is `mcp` alone) is a target of the MCP chain. On its MCP endpoint only, a token the team
  issuer minted for that endpoint, whose actor is the client of an app such an entry names, is taken
  as the person this app's own directory binds the login to, never admitting, seating or joining
  anyone, and its keys are capped to the ones this version declares for that app. Everywhere else
  the token is refused as before. That app must be a dependency (`substrat.dependencies`), since the door asks it which
  client it is. The master's half is `mcpApps`, above.
  For a target to be reached, its install must also be marked as signing in at the team's shared
  issuer (`substrat:auth:shared-issuer`), and its delegation must name `peer` beside `mcp`, or the
  team auth server's person exchange mints no token for it.
- `signUp` (optional): `{ "role": "<role>", "record"?: "<operation>", "setting"?: "<KEY>", "rateSetting"?: "<KEY>" }`, open
  sign-up (#3378).
  Someone signed in whom nothing else lets in (no binding, no open owner seat, no invite or invite
  address) and whose issuer verified their address is let in as a newcomer: the door mints a
  principal, seats the role through the person door (so a role holding a key reserved to a system
  principal is refused), runs the record operation as them with no input, and gives them the
  declared bootstrap shapes on the record it returns, but only if nobody holds any of them on that
  record yet, a revoked holder included. Then it binds them, first write wins; a person who loses
  that race, or whose record is held, has the role revoked and is not let in. Sign-up runs last,
  so an invite still decides its own role. The role must be one the provision module defines,
  never the owner's or a service account's, and the record operation one the model declares, with
  no input. Off unless declared: a tenant cannot open it. With `setting`, a key the provision
  module's `envSpec` declares and not a secret, each install closes or reopens it for itself: the
  door reads that install's resolved value (delivered from its Settings → Environment, then the
  binding, then the declared default) on the routed scope, and lets a newcomer in only for `open`
  (trimmed, in any case) or no value. `closed`, a value of blanks only, or any other value lets
  nobody in so, so a mistyped value never opens it. Who is already bound still signs in.
  Without `setting`, it is open on every install, as before.
  A dependent (`people`) owns no people, so it opens no sign-up. On a fresh install the owner
  seat's first sign-in window is still open, and the first stranger takes the seat, not a role.
- `scopes` (optional, `"supervised"`): serve the scopes through the platform's supervisor (#3466,
  Track B). `ScopeDO` is then `defineScopeSupervisorDO`, and the kernel and the provision module's
  `MODULES` run as its facet, with no network and an empty env, loaded through the `SCOPE_LOADER`
  binding from a bundle the release carries as a Text module (`substrat-scope-facet.txt`). The facet's module is derived when the
  bundle is built (`renderScopeFacet`), so the entry is still the one file checked in. The class
  keeps its name, so it serves fresh scopes only: an object that already holds a scope is refused on
  every call, which makes this a switch for an app with no scopes yet. Needs `substrat.slug`, which
  names the facet's isolate. Only Tock declares it, and Tock is pushed nowhere. The uploader ships the facet only behind a
  switch that is off everywhere, so `substrat push` and `substrat preview create` refuse it unless
  the control plane says it ships one, the platform build refuses it unless the builder's switch is
  on, and `substrat push --check` always does ([scope-facets.md](scope-facets.md) §6–§7). `substrat serve` runs it locally: it
  packages the facet from the app's own pins (`bundleScopeFacet`) and binds both names itself.
- `routesFacet` (optional, `true`, beside `scopes` and `routes`): run the app's own routes in an
  isolate of their own, per (release, tenant, app), rather than in the script (25d A,
  [scope-facets.md](scope-facets.md) §9). The entry imports no routes module and runs the door
  module's hooks in that facet. With `scopes: "supervised"`, where no scope class over the modules runs
  in the script either, the entry also imports no provision module: `substrat entry` has the app's own
  kernel state its modules and permission surface as data (`appDeclarationsOf`), writes that value into
  the entry, and the entry builds `MODULES`, `ROLES`, `permissions`, `envSpec` and `SERVICE_ROLES` from
  it (`declaredApp`), so its host registers every module and runs none of their code. It holds the
  operations and the API document as data too: the app's own vertical-host states what the mount reads
  off them (`operationSurfaceOf`), and the entry mounts the routes, the MCP tools and the reference from
  that (`readOperationSurface`), importing neither the model nor the document module. And the door
  module's options, each hook marked for the routes facet, which runs them from the module
  (`doorDeclarationOf`, `readDoorDeclaration`), so it imports no door module. And the world: its cast as
  data, seated by the script, and its `build` run in the routes facet, which imports the world module
  (`worldDeclarationOf`, `readWorldDeclaration`), so such an entry imports none of the app's modules. Refused beside
  `people`, whose `rolesFromMaster` is code, and beside `host`, whose `configureHost` is too. Only Tock declares it, pushed nowhere, and the uploader ships it only behind a
  switch that is off everywhere.

The provision module is the one `substrat.permissions` names. It must export `MODULES`, `ROLES` and
`permissions`, and may export `envSpec`; with `services` it must export `SERVICE_ROLES`, roles it
defines, none of them the owner's; with `people` it must export `rolesFromMaster`, a function from the
master's role keys to this app's own (a key it does not name maps to nothing). The tool loads it and the model, and refuses a declaration
that does not match them: an owner role no role defines, a join operation that is not declared or
whose input is not `{ displayName }`, a `world`, `document` or `routes` module without the export, a `door` module exporting no `DOOR` object, a `host` module exporting no `configureHost` function, a
`services` record with no `SERVICE_ROLES` or naming a role no role defines, a `signUp` role no role
defines or that is the owner's or a service account's, a `signUp` record operation that is not
declared or takes input, a `signUp` setting its `envSpec` does not declare or declares secret, a `signUp` `rateSetting` that is not a declared, non-secret `kind: "count"`,
`signUp` beside `people`, `people` without a
`substrat.people` to take the master from, a master no dependency names, or no
`rolesFromMaster`, a `substrat.people` the entry does not take its people from, a delegation on the
`peer` or `mcp` channel to an app no dependency names, and `refreshTokens` in an app that depends on no app to call.

## Routes of an app's own

A declared operation answers JSON in the shape its `output` declares, and the client and the
OpenAPI document are generated from that. A route that answers something else (a file to download,
a page, a webhook that reads its raw body) is declared as a module of the app's own, which the
entry mounts (#3523, RFC `one-model-for-shipped-code.md` §5.3):

```ts
import type { Hono } from 'hono';
import type { EntryRoutes, Env } from './worker.generated.js';

export function mountRoutes(app: Hono<{ Bindings: Env }>, { door, stub, nodeFor }: EntryRoutes): void {
  app.get('/api/lists/:listId/export.md', async (c) => {
    const scope = await stub(c); // the signed-in caller's, 401 for nobody
    …
  });
}
```

- **Where it is mounted.** After `invocationLog` and `door.mount`, before the declared operations,
  the platform's `/internal/*` contract and the catch-alls. So every route is logged, `/api/auth/*`
  and `/api/me` stay the door's, and an unknown path still gets the 404 problem. A route on a
  declared operation's method and path would shadow it, so do not write one.
- **What it is handed.** `door` (the caller's scope, files and settings, a call to another app
  as them, and the accessors below), `stub` (the caller's scope stub, flagged as the declared operations' are) and `nodeFor`
  (the routed tenant and scope, from the router's verified assertion). Not the host: a route acts
  as the person signed in, through the same checks an operation runs, never as the platform. The
  one platform act it may ask for is `grantDeclaredShape(c, entity, principal)`: every shape the
  provision module declares `bootstrap` with a table holder on that entity's type, each as the
  reconcile treats it, for a record the route has just linked to a person, and only for a
  signed-in caller. The reconcile tops a holder up but gives a shape to nobody who does not hold
  it yet, so meridian's routes give a new employee theirs when `hr/create-employee` links a login.
- **A scope store, K-64's way.** A route that calls a store uses `door.storeCall(c, { mint, mintInput,
  binding, operation, input })`, the common case of check, mint, call, record (#3378). `mint` is
  the app's own operation that calls `ctx.storeProof(binding, operation)` and returns the
  proof: it checks the key the app declared for the store operation and records a one-use
  proof in its committed transaction. The door then calls the host's store door on the routed scope
  as the same caller, which spends the proof before the store is reached, and answers what the store
  answered. The call is the store-call line on the request. What the app records about the
  answer is a second operation of its own, invoked on `stub(c)`. A mint that answers
  anything but a proof for this binding and operation is refused before the door. With `child`, the
  same call is made in a child of the routed scope (below). Who the call is for (K-67) is the route's `onBehalf`;
  naming none, an app that declares `runtimeNeeds.scopeStores` beside its routes has the entry
  write the door's `storeCalls` from the platform's `SUBSTRAT_STORE_CALL_PERSON`, bound `on` at
  upload only for an app the control plane's `VERTICAL_STORE_CALL_PERSON` names (exact app IDs,
  none by default, never fleet-wide, since the router takes a person for one selected store script
  alone): unbound, the app's call; on, the signed-in person's, as `onBehalf: 'session'` makes it, with sessions keeping their refresh
  token while it is on (logout deletes a kept one either way). `onBehalf: 'app'` is the app's call
  either way, and so is a call from an instance that signs nobody in at an issuer or a request with
  no session that keeps a token: an API or MCP caller presenting a bearer, or a session from before. A door module may not set it. `packages/adapter-cloudflare/store-entry` holds the whole
  path in workerd: a fixture's entry, rendered by the current `renderEntry` and run as the uploader
  ships it, mints, spends and records a call on the platform's hop, and shows neither the proof nor
  the mint's input.
- **A child scope.** A route reaches a child of the routed scope with `door.child(c, childScopeId)`,
  the signed-in person's stub there with their verified address, and the child's store with
  `door.storeCall(c, { child, … })`, whose mint runs in the child too (#2995). Both open the host's own
  child doors (`getChildScope`, `getChildScopeStore`) with the routed scope as the parent. The host
  judges the link, so a route may take the child's ID from the request: a scope that is not this one's child is
  `not_found`, and a child type that takes no calls from its parent is `forbidden`. The person holds
  only what they were granted in the child, and the door seats nobody there: neither the join nor a
  declared `self` shape runs in it. An exchange between the two is the route's: the parent's operation
  commits first, then the call into the child, then a second operation in the parent records the
  outcome. On a deployed app the store call leaves through the router, which refuses a child's until
  it is set to admit one, and takes it as the app's only: naming no `onBehalf`, a child's call is the
  app's whatever `storeCalls` says.
- **How it is typed.** With `routes` declared, the entry exports the types `Env` and `EntryRoutes`,
  and the module's signature is written against them, so a mismatch is a compile error at the
  entry's call. The module imports a type from the entry and the entry imports the module, which
  is fine for types. It also means the module compiles with the entry (`tsconfig.worker.json`), not
  in the node program, so keep its logic in a plain module beside it that a node test can drive.
  `demos/todo/src/export-routes.ts` mounts the route, `src/list-export.ts` walks the pages and
  `test/list-export.test.ts` tests the walk.
- **What it is not.** A declared route is in neither `openapi.json` nor the generated client, and
  no gate reads what it does: the model does not describe it. Keep one only when an operation
  cannot say what it answers. The tool refuses a module without a `mountRoutes` function; the
  compiler judges the rest.

## Door options of an app's own

`workerDoor` is the sign-in every generated entry mounts, and the entry writes its options from the
declarations: the directory, the routed node, the host, the settings, the join, the world, the
files. What an app decides about its people beyond that is a module of its own, which the
entry spreads into the door beneath what it writes, so the module adds options and replaces none
(#3524):

```ts
import type { EntryDoor } from './worker.generated.js';
import { ROLES } from './provision.js';

const roles = ROLES.map((r) => r.key);

export const DOOR: EntryDoor = {
  // `/api/me` beside the standard fields: what the screens read before their first operation.
  me: async (scope) => ({ can: ((await scope.invoke('cms/whoami', undefined)) as { can: object }).can }),
  // GET/POST /api/invites, POST /api/invites/:principal/revoke, POST /api/accept-invite.
  inviteLinks: { roles, admits: async (scope) => ((await scope.invoke('cms/whoami', undefined)) as { can: { admin: boolean } }).can.admin },
  // The platform's member verbs: the dashboard's Members section.
  members: { roles },
};
```

- **`me`** is asked of the caller's own scope stub, after they have arrived, and its fields go
  beside `principal`, `display` and `email`, which win a clash.
- **`inviteLinks`** mounts vertical-auth's four link routes over the door's node, host and
  sign-in. `admits` gates listing, creating and revoking, asked of the caller's own scope; anyone it
  refuses is 403, and every role an invite confers is bounded by what the inviter holds.
- **`invites`**, the door's other invite, names a person by address (K-61 phase 3): `roles`, and the
  app's own `send` and `cancel`, which run as the inviter around the platform's half. Any door
  option that is not one the entry writes can be named here; `invites` needs operations of the
  app's own to send and cancel with, so the template, whose people are added by staff,
  declares no `door` module and its AGENTS.md says where `invites` goes.
- **`sites`** lets a tenant's people pick among its scopes in-app, as Manyfold's sites: a request
  selects another scope of the routed tenant by id (`x-scope`) or by slug (`x-site`), looked up in
  the tenant's site registry, which the door fills as each scope is provisioned. Who a person is,
  their stub, their invites and the owner claim are the selected scope's; sign-in and the places
  report stay the routed scope's, since a tenant has one login across its scopes. A header naming
  nothing of the tenant's selects the routed scope, and `getScope` re-checks the pair.
- **`members`** hands the platform the member verbs over the same directory, so a person invited
  from the dashboard accepts at the app's own route. Without it, `/internal/members*` is 501.
- **`ownerClaim`** names the claimed thing in the signed-out refusal (`noun`) and runs `onClaimed`
  as the owner just seated, before the answer: ticket0 puts its first colleague in its staff
  directory there.
- **`admitByAddress: false`** turns off admission by verified address (K-61 phase 3), for an app
  whose own invite flow acts on the accept: ticket0 records a staff profile and binds a customer to
  their contact, and an invitee admitted by address first would find the invite spent. A seat a
  manager reserved for the owner's address is still claimed.
- **`unbind`** mounts vertical-auth's `POST /api/bindings/:entityType/:entityId/unbind` (#1686).

The service accounts are not a `DOOR` option but an entry field (`services` above), so the entry
tells the host about them as well (`servicePrincipals`, so a reconcile does not count them as
people). The door mints one per role at provision: a role missing from the record is minted and
recorded, and only then granted its role, so a failure in between leaves a recorded principal the
next reconcile grants rather than an orphan holding a key. A role the record lacks reads as that
service missing, never as the scope unprovisioned.

A routes module reaches what the door holds through the door itself, never the host:

- `door.caller(c)`: the signed-in caller bound here, with their session's expiry, or null. A live
  feed's subscriber.
- `door.subject(c)`: who the issuer says is signed in, bound or not. For accepting an invite.
- `door.service(c, role, options)`: a service account's principal and a stub acting as it, or null
  before provision minted it. For a public door nobody signed in to.
- `door.liveReads(env)`: the host's live-read surface, subscribed only as `caller` or a `service`.
- `door.inviteDesk(c)`: the scope's invite rows and the host's invite verbs, each that confers or
  withdraws bounded by the caller it names, for an app whose invite flow is its own (ticket0's,
  over `harness/invites.ts`).

`EntryDoor` is `WorkerDoorDeps` without the options the entry writes (`services`, `people`,
`refreshTokens` and `signUp` among them), so the compiler refuses a module that names one of those. With `people`
it also drops `invites`, `inviteLinks` and `members`, so a dependent's module that names one fails to
compile rather than the door refusing it as the worker starts. Like a routes module, it imports a type from the entry, so it
compiles with the entry and not in the node program.

## Running it locally

The same entry runs locally (#3525, RFC §5.3). Before it starts anything, `substrat serve` holds a
declared entry to its declarations, as `substrat entry --check` does, and refuses a missing or stale
one with `substrat entry` as the remedy; `substrat push` does the same before it builds. Without
that, a local run served the wiring the file last held, and with `watch` on nothing said it was
behind. A project declaring no `substrat.entry` is not judged. `substrat serve` runs the declared entry in
workerd under the project's own wrangler, with the config a push derives from `runtimeNeeds`
and two values of its own: `ALLOW_DEV_NODE`, so every request is answered from the entry's dev
node (`DEV_NODE_TENANT_ID` and `DEV_NODE_SCOPE_ID` in `@substrat-run/contracts`, the one copy
the emitter writes into every entry), and a `PLATFORM_SECRET` drawn fresh for the run. Then it
does what the platform does for a seeded preview (#3108), over the same `/internal/*` verbs:
provision the dev node, mark it a clean-room copy, seat the `world` the entry names, and deliver
`substrat:auth` pointing at the app's dev issuer. A small proxy in front keeps `Host` (the
door builds its callback from it), refuses `/internal/*` as the router does, and drains the
scope's mail into `.data/outbox` when a response carries the kick header, writing the same
`.eml` files and settles as adapter-sqlite's `devMailOutbox` (both from `outboxMailOf` in
contracts). The scope persists in `.data/serve/`. The static files a push uploads beside the
bundle (`runtimeNeeds.assets`, or an authored `wrangler.jsonc`'s `assets`) are handed to wrangler,
routed as the upload routes them, so a file an app serves as an asset answers locally too.
The scope's attachments land in a local bucket, bound under the name the host reads the dev
tenant's files by (`ATTACHMENTS__<tenant>`), as the platform binds one per installed tenant.

Every demo on a generated entry runs this way: `demos/todo`, `demos/manyfold`,
`demos/ticket0`, `demos/tock` and `demos/notes` (#3378), each with
`substrat serve` as its `server` script, a `world` in its entry, and no `src/server.ts`. A world
seats one scope, so a local run holds what one scope holds: Manyfold's café alone,
ticket0's own desk without Kestrel, its inbox
filled by the widget rather than seeded, since the seed acts as service accounts a world does not
hold; Tock's publisher without Petra's. The node
seeds (`src/seed.ts`) keep the multi-scope worlds for the scenario
suites. Todo's node app (`src/app.ts`) stays too, for the tests that drive it without a port, the
Notes pair's among them.

`substrat serve` carries peer calls between the apps it runs (#3378). `--peer <dir>[=<port>]`
serves another project beside the main one, each on a dev node of its own (the same ids, in its own
storage, under the main project's `.data/serve/peers/<slug>`), and a peer given a port answers there
for its screens too. Each entry runs in workerd through wrangler's programmatic `unstable_startWorker`,
loaded from the project's own wrangler, with an outbound hook: every fetch the worker makes passes
through it, as every dispatched fetch passes the egress worker hosted. A call to the reserved peer
address (`PEER_CALL_URL`) is carried as the router carries it (`packages/cli/src/serve-peers.ts`):
the strict `peerCallRequest` body, the caller named by `substrat serve` from the worker it started and
never by the request, the router's refusals in its words (a chain at `PEER_CALL_DEPTH_MAX`, a target
`substrat.calls` does not declare, a call to itself, a target nobody serves answered as one not
installed), then the target's `/internal/vertical-invoke` behind its secret, where its own door admits
the peer (`peers`, the operation allowlist, the switch) or verifies a delegated token, and the answer
relayed as egress relays it. Locally the depth is read from the trace each dispatch continues, rather
than from a dispatch parameter, a fetch from inside a Durable Object passes the hook where hosted it
fails at the socket, and any other fetch leaves unchanged, as it did from `wrangler dev`.

Served with peers, each app signs in at the issuer as a client of its own, named by its slug
(`localClientIds` in `packages/cli/src/serve.ts`), and is told its issuer is shared
(`substrat:auth:shared-issuer`), as the dashboard tells an app on a team auth-server (#1683): a
presented bearer must then be the app's own token, so one minted for another served app is
anonymous here, and the door of the person contract knows its own client, which it needs to admit a
call made for a person at all. A project served alone keeps the one client it always had,
`substrat-local`, and its bearer path as it was. The person contract tells apps apart by their
clients: a dependent admits a call made for a person only with a token whose actor is the client its
master answers `PEER_CLIENT_OPERATION` with and whose audience is its own, and the issuer's peer
exchange refuses an actor naming itself as the host. Under one shared client the master's own id token would carry the
dependent's audience and no exchange could be made. The slug is what a pair's node harness already
signs each app in as, so a dev issuer's `--delegations`, keyed by client id, holds for both.

`demos/notes` runs this way beside Todo (#3378): its `server` script is
`substrat serve --peer ../todo=<port>`, and its `issuer` script starts the dev issuer with Todo's cast
and Notes' `--delegations`, keyed by the client ids above. Notes seats no world: its people are
Todo's, so its scope starts empty and a person is let in as Todo answers, with the roles
`rolesFromMaster` maps Todo's to, kept for the `ttlSeconds` its dependency on Todo declares (30 here,
so a switch flipped at Todo shows within the minute). Todo, served as the peer, seats its own world.
Notes' item-note routes ask Todo to vouch with a peer call as Notes (`peerClient('todo')`), and the
same routes are mounted by the node app its suites drive (`src/item-notes.ts`). Todo declares
`refreshTokens`, uses Notes' `@notes/notepad@1` as the person and names Notes nowhere, and serves the
notepad at `/api/plugins/notes/notes` and the item notes beside it through `door.peerAs`, capped to
the keys that offer opens for a person.

Run in workerd this way, each app signs a person in through the issuer's round trip as its own
client, Notes' principal for a person is Todo's, a member without plugin access holds nothing, a
login Todo does not know is refused, a grant or a revoke at Todo reaches Notes within the TTL, an
item note is refused for a list Todo does not vouch for, and Todo reads and writes the notepad as
the signed-in person.

The item-note panels Todo's own screens draw are carried over the same way. They used to reach
Notes through Todo's dev proxy (`/plugins/notes/api`) with the browser's Todo session, which the node
pair accepted only because both of its logins signed sessions with one fixed secret; on generated
entries each app's session is its own, as deployed, so Notes refused it and the panels stayed
hidden. Now the browser asks Todo only: Todo's routes (`src/notes-plugin-routes.ts`, under
`/api/plugins/notes`) read a list's item notes, or every item note, through `door.peerAs`, as the
person, and keep only those on lists the person's own read of the list (`todo/get-list`) succeeds for in Todo, the
question Notes' door asks Todo with `todo/vouch-access`. Notes delegates `item-note:read` to Todo
for this and keeps `item-note:write` to itself (`spec/concept.md`), so the panels read and do not
write. The proxy is gone.

## What a hand-written entry does today

The list the generated entry must cover before every app can move to it. "Generated" means
the first version of the renderer emits it. The rest are follow-ups.

| Duty | Who does it today | Generated |
|---|---|---|
| Export the scope class, `defineScopeDO(MODULES, {}, { permissions })` | every entry | yes |
| Re-export `IdentityDO`, the tenant's identity directory | meridian, manyfold, ticket0, the template (until #3524) | yes |
| Export a `SweeperDO` with the version id and a 120 s interval, or leave it to the platform's (#1902) | meridian, ticket0, the template (until #3524) | yes |
| Declare `Env`: `SCOPE`, `AUTH`, `SWEEPER`, the two platform secrets, `ALLOW_DEV_NODE`, `SUBSTRAT_VERSION_ID` | every entry | yes |
| Read the routed (tenant, scope) from a verified router assertion, a fixed dev node only under `ALLOW_DEV_NODE`, 400 on a bad assertion and 503 on none | every entry | yes |
| Build the host: `CloudflareScopeHost` with the attachment extractors and `permissions`, every module registered (`lint:host-permissions`) | every entry | yes |
| Mount `invocationLog` first, verifying the router's assertion (`lint:invocation-log`) | every entry | yes |
| Sign-in through `workerDoor`: `/api/auth/*`, `/api/me`, the owner claim, join, self-held bootstrap shapes, invite by address | the template, until it moved (#3524) | yes, with `join`; `invites` with `door` |
| Sign-in hand-rolled: `authProviderFor`, `mountSession`, `mountOwnerClaim`, `mountInviteRoutes` with invite links | nobody since #3524 | yes, through `workerDoor` with `door`: invite links and `/api/me`'s own fields (manyfold, meridian); the owner claim's noun and first colleague, unbind and address admission off (ticket0, whose own invite flow is a route over `door.inviteDesk`) |
| A tenant's scopes selected in-app (`x-site`, `x-scope`), sign-in kept on the routed scope, each scope recorded in the tenant's site registry at provision | manyfold | yes, with `door`'s `sites` (#3524) |
| A scope stub carrying `kickFlags`, so a committed intent or export is drained in seconds | every entry | yes |
| The declared operations' routes, `mountOperations`, with published module route bags beside the app's own | every entry | yes (`operations` takes a list) |
| A generic `/api/invoke` (and `/api/op/*`) written by hand | nobody since #3524 | no: the declared routes cover what todo serves; the template's `/api/invoke` and meridian's `/api/invoke` and `/api/op/*` are routes of their own (`routes`); manyfold had one too, until its operations were bound to HTTP and its pages moved to the generated client (#4571), and a generic door is a follow-up if more screens need one |
| `/openapi.json` from `API_DOCUMENT`, `/api/docs` and `/api/mcp` | todo's server, meridian, manyfold, ticket0 | yes, with `document` |
| A docs page of the app's own (`DOCS_HTML`) | meridian | with `routes`: meridian serves its own at `/api/docs`, registered before `mountOperations`'; manyfold serves the platform's reference since it moved |
| `mountPlatformSurface`: the whole `/internal/*` contract, the owner seat, the door's hooks | every entry | yes |
| Keep the sweep roster in step: `noteScope` on provision, `forgetScope` on delete | meridian, ticket0, the template (until #3524) | yes |
| Provision hooks of its own: a pending owner, places reported to the identity pool (#1670), owner of record, members, config | meridian, manyfold | yes: the door's hooks cover the seat, places, owner of record and config; members with `door` (#3524) |
| Answer any other `/internal/*` with 501, never a 200 fallback | meridian, ticket0 | yes |
| Unknown `/api/*` as a problem document | manyfold, meridian, the template (until #3524) | yes |
| The SPA as native assets with `runWorkerFirst` (#340) | meridian, ticket0, manyfold, todo | not needed: native assets need nothing from the entry. Manyfold inlined its app into the worker until it moved (#3524); nothing inlines one now |
| Routes of the app's own outside its operations (manyfold's `/api/sites`, ticket0's widget, inbound mail, sign-up pages, replies) | manyfold, meridian, ticket0 | yes, with `routes` (todo's list export, manyfold's sites, meridian's `/api/invoke`, `/api/op/*` and docs page); ticket0's widget, sign-up pages, inbound mail, reply sweep, knowledge-base refresh and root `/openapi.json` (#3524); handlebar's repair timeline and protocols, tock's upload, profile, count-all and root `/openapi.json` (#3378) |
| Service principals minted at provision and kept in the identity directory | ticket0, the shop (its anonymous visitor) | yes, with `services` (#3524): minted by the door's provision hook, told to the host, acted as with `door.service` |
| A connector the app declares (`declareScriveConnector`), model host and attribution, mail transport | meridian, ticket0 | a declaration on the host, with `host` (#3524); ticket0's model host, attribution and mail transport are its routes module's, over its own bindings and `door.settings` |
| The providers an app defines itself (`defineConnectors`), mounted on the platform surface and their events routed on the host | the fixture `examples/connector-callbacks` | yes, with `connectors` (#3525) |
| A person given a declared bootstrap shape when a record links them (meridian's employee, `EMPLOYEE_SELF`) | meridian | with `routes`: `grantDeclaredShape` |
| Background work kept alive with `executionCtx.waitUntil` | ticket0 | with `routes`: a route's own `c.executionCtx.waitUntil` (ticket0's assistant turn and its reply-mail sweep) |
| Live reads: `/api/live`, and a feed of the app's own (ticket0's portal and widget feeds) | ticket0 | with `routes`, over `door.liveReads` and `door.caller` or `door.service` |
| The person contract: a dependent's `people`, a master's `refreshTokens` and `peerAs` | notes and todo, locally; none hosted | yes, with `people` (master and ttl from `substrat.people`, roles from `rolesFromMaster`, delegations from the modules) and `refreshTokens`, whose routes call with `door.peerAs`. Notes declares `people` and Todo `refreshTokens`, both run with `substrat serve --peer` (#3378) |
| Open sign-up: any verified sign-in becomes a shopper with a customer record of their own | the shop's node server, until #3670 | yes, with `signUp` (#3378): the role and the record operation, the record's bootstrap shapes given only where nobody holds them, and the setting each install closes it with (the shop's `SIGN_UP`) |
| A different kind of worker altogether: the issuer's own Durable Object | auth-server | out of scope: not an app on this shape |

## What the generated entry never does

- It never hands the host a platform-only option (`PLATFORM_ONLY_HOST_OPTIONS` in model-emit, today
  `declaredEntitlements`, K-82, #1343 2b). Such an option makes the host answer from the app's own code
  a question the platform otherwise answers: a host declaring an entitlement holds it on every tenant it
  serves, so an app passing one would call itself entitled to a module its tenant has not paid for.
  `renderEntry` refuses a config that carries one, whatever the app declares, and the generated
  platform host, when it is built, reads the same list. Only the platform's own apps pass it, from
  their own hand-written entries (the dashboard). A hand-written entry of a pushed app can still
  write it, which `substrat push` does not refuse yet (below).

## What the generated entry does not do yet

- A local run is one scope per app, behind no router assertion and no platform entry, sending
  nothing but mail and peer calls between the apps it serves (above). Its settings are only the sign-in, and a connector it declares has no connection,
  so Meridian's contract is not issued locally.
- An outside app emits it with `substrat entry` (`--check` in its own CI), rendered by the
  model-emit it pins, and `substrat push` and `substrat serve` refuse a declared entry that is
  missing or stale before they build anything (#3525). The platform's build re-emits it too, by the
  model-emit the project pins, and refuses a release whose committed entry is missing, stale or
  cannot be rendered from its declarations (D-76, `entryVerdict` beside `checkSurface`), so a push
  from an older CLI or a studio **Build release** is held the same way. Only a project that
  declares `substrat.entry` is judged.
- `substrat push` does not refuse a hand-written entry (#3525). Every demo and platform app on this shape
  and every new builder studio build runs a generated one (#3591). Still written by hand: the fixture
  `examples/connector-callbacks`, until a release carries `connectors` (above), `demos/auth-server`, which
  is not an app on this shape, and a studio project laid before #3591, which deploys the entry it was laid with.
  An app that keeps a hand-written entry may still ship both scope forms from it, with
  `substrat.handWrittenEntry: { "scopes": "new-supervised" }` ([scope-facets.md](scope-facets.md) §7).
  That declaration and `substrat.entry` exclude each other, and it takes no other key.
