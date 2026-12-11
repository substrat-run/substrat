# Scaffold — the first build

## The model is FIXED. Transcribe it.

`spec/model.ts` is approved and appears in your context. The entity model and the
operation surface are **decided** — transcribe them, never re-derive them:

| in the model | becomes |
|---|---|
| `defineEntities` | the migrations (generated, see below), and `manifestEntities(...)` in the manifest |
| `parents` | `entityRelations` — spread from `manifestEntities`, never hand-written |
| `defineOperations` | one registered operation per key, each checking its declared `permission` |
| `input` | the schema the handler parses — **import it, do not restate it** |
| `output` | the handler's return type, bound with `...operationsFor(operations)({ … })` in the registration |
| `emits` | the `ctx.emit` call, using `entityIdFrom` for the entity id |

Do not add an operation the model does not declare, rename one, or change an
input or return shape. **You cannot edit `spec/model.ts` — the write is refused.**

If the model is genuinely wrong — a declared return the handler cannot produce,
an operation that cannot be implemented as specified — that is real information,
and it goes **back to the model phase**. Say so plainly and stop. Do not reshape
the code to make a wrong model compile, and do not work around it: a build that
works around a wrong model is how a whole app comes to agree with a
contract nobody meant.

Import the published modules' schemas rather than retyping them: `workOrder` is what an
operation returns, `workorderRow` is what the module stores, and they differ.

---

Translate the approved spec/concept.md for everything the model does not carry —
behaviour, pricing, denials, the seed cast; never re-derive the domain. Its
sections map straight onto the build: cast and roles → seed roles/grants; the
thing that moves → composing a published module; the data → migrations; who is denied
what → permission checks and portal grants; the scenario →
test/scenario.test.ts. If a needed decision is missing from the concept, take
it back to the builder — do not invent it here.

## package.json

Projects are standalone source repositories. Use published, pinned versions of
`@substrat-run/*` packages; platform dependencies must not use `workspace:`, `catalog:`,
`file:` or links to the platform checkout. `pnpm add --save-exact` resolves the available package version.
Typical dependencies: `contracts`, `kernel`, `adapter-sqlite`, plus the published modules composed (`engine-*`).
**The project files are already here.** `package.json`, `tsconfig.json`, `tsconfig.worker.json`,
`vitest.config.ts`, `test/setup.ts`, `src/routes.ts`, `src/entry-routes.ts`, `pnpm-workspace.yaml` and
`app/` were laid down from `template` and `portal`, and installed. Do not copy or read them from a
reference. `src/routes.ts` exports `mountApi`, which mounts every operation `spec/model.ts`
declares at its `http`, `POST /api/reads` and `POST /api/invoke` (the app's generated client calls the
first two), and `mountInvoke`, that last route alone, which `src/entry-routes.ts` mounts in the
deployed entry: keep both as they are.
The deployed entry is generated, never written: `src/worker.generated.ts`, from `substrat.entry` in
package.json. Do not write a `src/worker.ts`. Once `src/provision.ts` exports `MODULES`, `ROLES`,
`OWNER_ROLE_KEY` (one of `ROLES`), `permissions` and `envSpec`, the host declares `substrat.entry`
after your turn: the operations `spec/model.ts` exports, that owner role, the model's join when it
takes `{ displayName }` and nothing else, `src/world.ts`, and `src/entry-routes.ts`. It then
re-emits the entry from that declaration after every turn, and the `entry` gate says when the
declaration is wrong. To change what the entry does, change the declaration, never the generated
file. `pnpm typecheck` compiles it. Edit `package.json`: the name and `substrat` block, and drop the
published modules (`engine-*`) you do not use, but keep `wrangler`, which the push builds with, and keep
`"sendsEmail": true` under `substrat` whenever `src/` calls `requestEmail` (it is already set when
the concept invites by email), and keep `runtimeNeeds.build` and `runtimeNeeds.assets`: they are
what serves `app/` once deployed. Keep its versions: never look a version up or write one from memory.
The dev server, `src/server.ts`, listens on `process.env.PORT ?? 8891`, the port
`app/vite.config.ts` proxies to; the todo reference's own port is the demo's, not yours.

Declare the app: `"substrat": { "slug": "<slug>", "name": "<Name>", "permissions":
"src/provision.ts" }` — the file exporting `MODULES` and `ROLES`. The studio renders
`PERMISSIONS.md` from it after every turn (the permission review a person signs off),
and the permissions gate is red without it once `src/module.ts` exists.
Scripts: `"typecheck": "tsc --noEmit && tsc -p tsconfig.worker.json --noEmit"` (the second half compiles
the worker, which `tsconfig.json` leaves out), `"test": "vitest run"`,
`"dev": "tsx src/server.ts"`. devDependencies: `typescript`, `tsx`, `vitest`, `hono`,
`@hono/node-server`, `@types/node`. Run `pnpm --ignore-workspace install` from the project
via run_command after changing package.json, and commit the project's `pnpm-lock.yaml`.
If `app/` has its own package.json, add a project-owned `pnpm-workspace.yaml` covering
`.` and `app` so a root install includes the UI. Internal project packages can use
workspace references; the platform packages still use published versions.

For a hosted release, declare `substrat.runtimeNeeds` with the Worker entry, runtime
requirements, own stores and asset build command. The Worker entry must use the hosted
adapter and the app host (`@substrat-run/vertical-host`); the local SQLite server remains a development entry.
A release is built on the platform from saved source with a frozen lockfile, so local
build outputs and the platform checkout are never deployment inputs.

## The files

**Copy the reference before you write.** `list_reference` / `read_reference` open
complete working apps, compiled against this platform on every change. From
`template`, read `src/seed.ts`, `src/world.ts`, `src/provision.ts`, `src/server.ts`, `src/routes.ts`
and `src/personas.ts` before writing your own; from `todo`, `src/module.ts` for
operations that create, link and share, and when the model has invitations, `todo/invite`
and `shareInvitedLists` there. When people are invited to join at a role, the deployed door is
given the `invites` in `src/door.ts`, named as `"door": "src/door.ts"` in `substrat.entry`:
`import type { EntryDoor } from './worker.generated.js'; export const DOOR: EntryDoor = { invites: { … } };`,
and the template's `src/server.ts` shows the same `invites` the dev server is given. Copy their shape with your domain's names: that is how a host is built, a tenant
and scope provisioned, roles defined and assigned, and an operation invoked as a
person. A file you would keep mostly as it is goes in with `copy_reference`, then
gets edited, rather than being read and written back. Where this skill and the reference disagree, the reference wins — it is
compiled, this text is not. Never reverse-engineer that API from
`node_modules/**/*.d.ts`.

**src/manifest.ts** — the declarative surface:

```ts
import { moduleManifest, permissionKey } from '@substrat-run/contracts';
export const APP_PERM = {
  customerManage: permissionKey.parse('customer:manage'),
  jobPrice: permissionKey.parse('job:price'),
  portalReadOwn: permissionKey.parse('job:read-own'),
} as const;
export const appManifest = moduleManifest.parse({
  id: '@app/bikeshop', version: '0.1.0', kernelContract: '^0.0.1',
  permissions: [ // key + human description — these feed the permission review
    { key: 'customer:manage', description: 'Create and edit customers' },
    // …one per key
  ],
  events: { emits: ['bikeshop.job-priced'], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  entityRelations: [ // child → parent edges the permission walk follows
    { entityType: 'bike', parentType: 'customer' },
    { entityType: 'workorder', parentType: 'bike' }, // links a published module makes must be declared too
  ],
});
```

Keep the perm consts beside the manifest so "add a permission" is one edit.
Permission keys are host-local vocabulary (`customer:manage` is fine); roles are
named for the persona.

**src/migrations.generated.ts** — generated from `spec/model.ts` after every turn, with
`journal.json` as its record: `export const migrations: SqlMigration[]`. Register it as the
module's migrations and never write DDL for the model's tables, nor a `src/migrations.ts`: a
table that should change is a change to the model, and the next turn appends its migration.

**src/module.ts** — operations + registration:

```ts
import { moneyOf, mulMoney, addDecimal, type EntityRef } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid, type ModuleRegistration } from '@substrat-run/kernel';
import { createWorkOrder, getReportedLines, completeWorkOrder, PERM as WO } from '@substrat-run/engine-workorder';
import { APP_PERM, appManifest } from './manifest.js';
import { migrations } from './migrations.generated.js';
import { operations } from '../spec/model.js'; // the declared surface, approved in the model phase

export const appModule: ModuleRegistration = {
  manifest: appManifest, migrations,
  // the handlers, held to the declaration: each `input` is typed from it and already parsed
  // against it by the host — so a handler never declares or parses a schema of its own
  ...operationsFor(operations)({
    'bikeshop/create-job': async (ctx, input) => { // namespaced '<app>/op-kebab'
      assertAllowed(await ctx.check(APP_PERM.customerManage));
      // app work (price/label) + the published module's call in ONE transaction:
      const wo = await createWorkOrder(ctx, { /* … */ });
      ctx.sql/* own side tables only */;
      ctx.link({ entityType: 'workorder', entityId: wo.id }, { entityType: 'bike', entityId: input.bikeId });
      ctx.emit({
        type: 'bikeshop.job-created', schemaVersion: 1,
        entity: { entityType: 'workorder', entityId: wo.id }, piiClass: 'none',
        payload: { /* fat — a consumer must never need a cross-module read */ },
      });
      return { id: wo.id };
    },
  }),
};
```

**src/seed.ts** — host + idempotent world:

```ts
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { workorderModule, PERM as WO } from '@substrat-run/engine-workorder';
export const MODULES = [workorderModule, appModule];
export function buildHost(dir: string) {
  const host = new SqliteScopeHost({ dir });
  for (const m of MODULES) host.registerModule(m);
  return host;
}
```

Seed: provision tenant+scope(s) and define roles per tenant from the published modules' PERM +
APP_PERM; then let `seatWorld` from `@substrat-run/kernel` seat the cast in each
and build the records, and persist the cast (principal ids + record ids) to a
JSON file so restarts reuse it. **Seed two tenants** — the second is the
attacker the scenario needs. The cast and its records live in `src/world.ts`,
node-free, as `template`'s does: `WORLD = { personas: PERSONAS, build }`, where
each persona in `src/personas.ts` carries its `role` (`elsewhere: true` for the
other tenant's attacker), and `build` creates entities via `as(sub).invoke`
(never raw SQL) and gives portal principals their entity-narrowed grants with
`grantShape`. The generated entry names the same world (`substrat.entry.world`):
it is what a seeded preview of the deployed app holds, so the studio's Run
signs in as these personas. Export `MODULES` and
`ROLES: RoleDefinition[]` (from `@substrat-run/contracts` — `{ key, permissions,
source: 'vertical' }` — `vertical` is the code's name for an app — the same table `defineRole` is fed) so the permission
surface is a build-time fact tooling can read, not something buried in seed
calls.

Do not add `src/api.ts`: it opts the project into an API catalog this build does not emit.

**src/routes.ts + src/server.ts** — the HTTP surface, split so tests can drive
it:

- `routes.ts` exports `mountApi(app: Hono, resolveStub: (c) => Promise<ScopeStub>)`.
  Copy `template`'s `src/routes.ts`: it mounts every declared operation at its `http`
  and `POST /api/reads`, which the app's generated client calls, and the app does not
  work without them. Shared
  `app.onError`: `PermissionDenied` → 403, refused transitions/guards → 409,
  unknown entity/scope/operation → 404, else 400. No business logic in routes.
- `server.ts` is only the boot harness: build the host ONCE at startup on a
  persistent `.data/` dir (never `:memory:`, never per request — data must
  survive between requests), run the seed, link the personas, then sign people in
  with `devLogin` from `@substrat-run/dev-issuer`, exactly as `template`'s
  `src/server.ts` and `src/personas.ts` do: `/api/auth/*`, `/api/me`, and
  `resolveStub` = `login.caller(headers)` → `getScope`. No caller → 401. Never
  identify a caller from a header, cookie or picker the client sets: that is an
  impersonation bypass, and the app has no "switch person" control. Serve with `serve` from `@hono/node-server` (Hono's
  `app.fetch` takes a web `Request` — do not hand-wire `node:http` to it). Read
  `PORT` from env (the studio sets it).

seed.ts and server.ts are harness code — node imports are fine THERE, never in
module code. The scenario test bypasses HTTP entirely, so `test/server.test.ts`
(see the iterate skill) is the only proof this layer works — write it in the
same turn as routes.ts, not later.

Ids are BRANDED types (`PrincipalId`, `TenantId`, `ScopeId` — zod-branded
strings from `@substrat-run/contracts`): a raw header/JSON string does not
typecheck where the kernel expects one, and a bare `as` cast is the wrong fix.
Brand at the boundary with the contracts schemas, and note `getScope` takes the
principal FIRST:

```ts
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
// Cast entries loaded from the persisted JSON re-brand on load:
const p = principalId.parse(entry.principal);
const stub = await host.getScope(p, tenantId.parse(entry.tenantId), scopeId.parse(entry.scopeId));
const result = await stub.invoke('app/op-name', input);
```

Ids minted in-process by seed/provisioning are already branded — pass them
through; parse only what crossed a serialization boundary (headers, JSON
files, env).
