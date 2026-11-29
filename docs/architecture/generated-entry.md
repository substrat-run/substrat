---
status: building
layer: plan
description: A vertical's worker entry, emitted from its model and provision module, and what the hand-written entries do that it must cover.
---

# The generated worker entry

A deployed vertical's worker entry is the module `substrat push` names as `runtimeNeeds.entry`: it
exports the Durable Object classes and the Hono app the router dispatches to. Every vertical wrote
it by hand. [D-76](../decisions/D-076-a-generator-writes-typed-typescript-and-the-platform-refuses-a-release-whose-re-emitted-surface-differs-by-a-byte.md)
decides that it is generated instead, as the last link of the chain that already generates a
vertical's migrations, client and surface, and under the rules for generated files (#3378).

**What is built.** The renderer is `renderEntry` in `@substrat-run/model-emit`, beside
`renderClient`. The repo entry point is `tools/entry-emit.mts`, run as `pnpm lint:entry`, and CI
runs it with `--check`. A vertical opts in with `substrat.entry` in its `package.json`, and points
`runtimeNeeds.entry` at the file it writes. `demos/todo` is the first, with
`src/worker.generated.ts`, and serves one route of its own through it (a list as a Markdown file,
below). Every other vertical, and the scaffold template, still has a hand-written
`src/worker.ts`.

The gates that read an entry read the declared one: boundary-lint's R10 (which `substrat push` runs),
`lint:invocation-log` and `lint:schedule-sweeper` follow `runtimeNeeds.entry`, and
`lint:host-permissions`, `lint:worker-node-imports` and `lint:worker-entry-exports` already did. They
stay, because they also judge the entries that are still written by hand.

The platform entry (`tools/platform-entry-emit.mts`) stays in front of the generated one and is not
absorbed: the stamp, the envelope check and the supplied sweeper are the platform's, at the
platform's version. The generated entry is the vertical's, at the version it pinned.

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
    "routes": "src/export-routes.ts"
  },
  "runtimeNeeds": { "entry": "src/worker.generated.ts", "stores": [ … ] }
}
```

- `out`: the file written. It must end in `.generated.ts` and be the declared `runtimeNeeds.entry`.
- `model` and `operations`: where the declared operations are, as `substrat.client` names them.
  Both take lists. The routes are `mountOperations` over these, the derivation `routes.ts` uses.
- `ownerRole`: the role the owner seat takes. It must be one of the provision module's `ROLES`.
- `join` (optional): the operation a person's first arrival runs, with `{ displayName }`.
- `world` (optional): the module exporting `WORLD`, the sample a seeded preview holds.
- `document` (optional): the module exporting `API_DOCUMENT`, served at `/openapi.json` and
  rendered at `/api/docs`.
- `attachments` (optional, `true`): the door serves and removes files at `/api/attachments/:id`.
- `routes` (optional): the module exporting `mountRoutes`, the vertical's HTTP routes of its own
  (below).

The provision module is the one `substrat.permissions` names. It must export `MODULES`, `ROLES` and
`permissions`, and may export `envSpec`. The tool loads it and the model, and refuses a declaration
that does not match them: an owner role no role defines, a join operation that is not declared or
whose input is not `{ displayName }`, a `world`, `document` or `routes` module without the export.

## Routes of a vertical's own

A declared operation answers JSON in the shape its `output` declares, and the client and the
OpenAPI document are generated from that. A route that answers something else (a file to download,
a page, a webhook that reads its raw body) is declared as a module of the vertical's own, which the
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
- **What it is handed.** `door` (the caller's scope, files and settings, and a call to another app
  as them), `stub` (the caller's scope stub, flagged as the declared operations' are) and `nodeFor`
  (the routed tenant and scope, from the router's verified assertion). Not the host: a route acts
  as the person signed in, through the same checks an operation runs, never as the platform.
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

## What a hand-written entry does today

The list the generated entry must cover before every vertical can move to it. "Generated" means
the first version of the renderer emits it. The rest are follow-ups.

| Duty | Who does it today | Generated |
|---|---|---|
| Export the scope class, `defineScopeDO(MODULES, {}, { permissions })` | every entry | yes |
| Re-export `IdentityDO`, the tenant's identity directory | template, meridian, manyfold, ticket0 | yes |
| Export a `SweeperDO` with the version id and a 120 s interval, or leave it to the platform's (#1902) | template, meridian, ticket0 | yes |
| Declare `Env`: `SCOPE`, `AUTH`, `SWEEPER`, the two platform secrets, `ALLOW_DEV_NODE`, `SUBSTRAT_VERSION_ID` | every entry | yes |
| Read the routed (tenant, scope) from a verified router assertion, a fixed dev node only under `ALLOW_DEV_NODE`, 400 on a bad assertion and 503 on none | every entry | yes |
| Build the host: `CloudflareScopeHost` with the attachment extractors and `permissions`, every module registered (`lint:host-permissions`) | every entry | yes |
| Mount `invocationLog` first, verifying the router's assertion (`lint:invocation-log`) | every entry | yes |
| Sign-in through `workerDoor`: `/api/auth/*`, `/api/me`, the owner claim, join, self-held bootstrap shapes, invite by address | template | yes, with `join`; `invites` is a follow-up |
| Sign-in hand-rolled: `authProviderFor`, `mountSession`, `mountOwnerClaim`, `mountInviteRoutes` with invite links | meridian, manyfold, ticket0 | no: each moves to `workerDoor` first |
| A scope stub carrying `kickFlags`, so a committed intent or export is drained in seconds | every entry | yes |
| The declared operations' routes, `mountOperations`, with engine route bags beside the vertical's own | every entry | yes (`operations` takes a list) |
| A generic `/api/invoke` (and meridian's `/api/op/*`) written by hand | template (`routes.ts`), meridian | no: the declared routes cover what todo serves; a generic door is a follow-up if a vertical's screens need one |
| `/openapi.json` from `API_DOCUMENT`, `/api/docs` and `/api/mcp` | todo's server, meridian, manyfold, ticket0 | yes, with `document` |
| A docs page of the vertical's own (`DOCS_HTML`) | meridian, manyfold | no |
| `mountPlatformSurface`: the whole `/internal/*` contract, the owner seat, the door's hooks | every entry | yes |
| Keep the sweep roster in step: `noteScope` on provision, `forgetScope` on delete | template, meridian, ticket0 | yes |
| Provision hooks of its own: a pending owner, places reported to the identity pool (#1670), owner of record, members, config | meridian, manyfold | partly: the door's hooks cover the seat and config; places and members are follow-ups |
| Answer any other `/internal/*` with 501, never a 200 fallback | meridian, ticket0 | yes |
| Unknown `/api/*` as a problem document | template, manyfold, meridian | yes |
| The SPA: inlined into the worker (`serveAsset`) or native assets with `runWorkerFirst` | manyfold, meridian (inlined), ticket0 (native) | no: native assets need nothing from the entry; the inlined form is a follow-up |
| Routes of the vertical's own outside its operations (manyfold's `/api/sites`, ticket0's widget, inbound mail, sign-up pages, replies) | manyfold, ticket0 | yes, with `routes` (todo's list export); manyfold and ticket0 declare theirs when they move (#3524) |
| Service principals minted at provision and kept in the identity directory | ticket0 | no |
| A connector the vertical declares (`declareScriveConnector`), model host and attribution, mail transport | meridian, ticket0 | no |
| Background work kept alive with `executionCtx.waitUntil` | ticket0 | no |
| The person contract: a dependent's `people`, a master's `refreshTokens` and `peerAs` | notes and todo locally; none hosted | no |
| A different kind of worker altogether: the issuer's own Durable Object | auth-server | out of scope: not a vertical on this shape |

## What the generated entry does not do yet

- It runs hosted only. The node server (`src/server.ts`) is still each vertical's own, so "the same
  entry runs locally and hosted" (RFC §5.3) is not true yet.
- An outside vertical emits it with `substrat entry` (`--check` in its own CI), rendered by the
  model-emit it pins. The platform's build does not re-emit it (D-76, "Not built").
- `substrat push` does not refuse a hand-written entry. That waits until every vertical in this
  repository has moved.
