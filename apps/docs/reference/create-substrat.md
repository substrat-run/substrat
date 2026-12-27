# create-substrat

The initializer — scaffolds an app that installs, runs, and already carries the rules your
AI editor needs.

```sh
npm create substrat <dir>
npm create substrat .        # scaffold into the current directory
npm create substrat <dir> -- --template blank   # the same project without the sample app
```

[Getting started](/guide/getting-started) builds the smallest real thing by hand, package by
package, to show what the pieces are. This is the other entry point: the full project shape in
one command, for when you want to build an actual app rather than learn the layers.

## A blank start

`--template blank` writes the project with no sample app: one module named after the app, one
permission (`app:use`), one role (`owner`), one entity (`note`) with its table, two operations
and a scenario, composing no published module. It passes the same three gates and the same `substrat surface
--check` and `substrat entry --check` as the default. The rules and the build flow it carries
are the default's, and still speak of its bike shop as the worked example, which a blank project
does not have; `demos/todo` in the repository is the smallest one to read.

## What it writes

**The app skeleton** — a working bike shop, laid out the way the linter and tests expect:

```
src/entities.ts        defineEntities — what exists
src/operations.ts      defineOperations — the declared surface (input, output, permission, http)
src/manifest.ts        the module manifest + permission and env constants
src/migrations.ts      the append-only SqlMigration[] journal
src/model.ts           the emitted model, the artifact of record
src/module.ts          the handler bodies, bound to the declaration
src/provision.ts       MODULES, ROLES, grant shapes — what `substrat push` reads
src/seed.ts            a world to develop against, for the scenario tests
src/world.ts           the sample world (people and records) a local serve and a seeded preview both seat
src/personas.ts        the local dev cast, read by the dev issuer and the world
src/routes.ts          the HTTP API, DERIVED from the operations — it holds no table
src/entry-routes.ts    the app's routes of its own, which the generated entry mounts
src/worker.generated.ts  the worker entry, GENERATED from the declarations by `substrat entry`
spec/concept.md        the design document you approve before any code; `substrat concept sync` writes its generated sections
test/scenario.test.ts  the scenario, including the denials
test/entities.test.ts  the entity registry held to the tables its migrations create
test/invoke-route.test.ts  the hand-written /api/invoke route, held to the platform's one door
test/portal-shape.test.ts  the portal's entity-narrowed reads
test/setup.ts          the 50-byte LIKE/GLOB pattern limit, on by default (vitest setupFiles)
test/sql-limits.test.ts  proves the setupFiles wiring itself — goes red if setup.ts stops running
model.json             the emitted model, which `pnpm lint:model --check` holds to src/model.ts
PERMISSIONS.md         the permission snapshot the promotion checkpoint diffs, named for your project
```

`src/operations.ts` is where an operation is declared; `src/module.ts` holds only its body.
`src/routes.ts` derives every *operation* route from the `http` each operation declares, through
`mountOperations` from [`@substrat-run/vertical-host`](/reference/vertical-host), so a new
operation route is a declaration on its operation, never a handler added to an entrypoint. The
entry mounts the operations with `reads: true`, so the reads the model declares are also answered
together at `POST /api/reads`, the endpoint
[`@substrat-run/app-client`](/reference/app-client) keeps a page current through. The
worker entry, `src/worker.generated.ts`, is not written by hand: [`substrat
entry`](/reference/cli#entry) renders it from the `substrat.entry` block in `package.json`, and
`substrat push` and `substrat serve` refuse to run an entry that is missing or behind those
declarations. One route stays hand-written and is meant to: the generic `POST /api/invoke`
transport `routes.ts` defines and `src/entry-routes.ts` hands the entry, which keeps an operation
that declares no `http` of its own reachable. The permission keys `defineOperations`
takes are the same array `src/provision.ts` hands `definePermissions({ …, keys })`, which throws
at module load when those keys and `MODULES` disagree. [Agent rules](/guide/agent-rules) is
the same layout, emitted from the `AGENTS.md` the scaffolder writes.

**The instruction layer** — `AGENTS.md` (the rules) and `.substrat/playbook.md` (the build
flow). Among the rules: an app's pages call its API through the [generated
client](/reference/cli#client), never a hand-written `fetch` to its own `/api`, and a page that
shows data names the declared reads it shows and stays current through `@substrat-run/app-client`;
a model call comes after the person's permission check, and its usage line is saved in the same
transaction as the answer, by an operation only a role of the app's own holds. A command stub per tool makes Claude Code, Cursor and opencode all read the *same*
two files (Claude Code's `CLAUDE.md` is a one-line import of `AGENTS.md`). A session-start
hook points the agent at the docs matching the kernel version installed. This is the point of the scaffolder: the skeleton is small, but an agent that
already knows the [three-layer rule](/guide/architecture) and the
[module-code rules](/concepts/modules) is what makes the next hour productive.

**The generated configs** — `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`
and a project `README.md`, beside the template's `tsconfig.worker.json` (the worker's own
typecheck, against the Workers types, which `pnpm typecheck` runs after the node one),
`vitest.ui.config.ts` (`pnpm test:ui`, the live test dashboard on 127.0.0.1, refusing any request
without the token vitest prints) and `pnpm-workspace.yaml`. The project is one pnpm package with
one lockfile: `substrat push` warns about a lockfile below the project's root, for one release
before it refuses one, since the root `pnpm install` would leave that directory empty. The `package.json` carries the `substrat` block that
[`substrat push`](/reference/cli) reads — the permission surface it diffs at the promotion
checkpoint, and the runtime needs it derives deploy config from. You never author wrangler
config.

## Then the agent builds

```sh
cd <dir> && pnpm install
```

Open the project in your AI editor and start the flow — `/substrat` in Claude Code, the
`new-vertical` command in Cursor or opencode. See [building for AI agents](/guide/ai-agents)
for what that loop looks like and why the rules live in the repo rather than in a prompt.

## Signing in locally

```sh
pnpm dev
```

starts **two processes**: [`@substrat-run/dev-issuer`](/reference/dev-issuer) on `:8879`
and [`substrat serve`](/reference/cli#serve) on `:8891`, which runs the generated entry in
workerd under the project's own wrangler, the same file `substrat push` deploys. It provisions
one scope, seats the sample world from `src/world.ts`, and writes the mail the app queues to
`.data/outbox` as `.eml` files. `PORT` moves the app and `ISSUER_PORT` the issuer. The issuer is
a real OpenID Connect provider whose only shortcut is that `/authorize` lists the people in
`src/personas.ts` instead of asking for a password. Open `http://localhost:8891/api/auth/login`,
pick a name, and you are signed in through the same round-trip a deployment runs: the world
links each persona's `sub` to a principal in the identity directory, so the app never learns who
you are from anything but a verified token. There is no dev header and no dev auth branch. A
script that needs to act as someone mints a bearer at the issuer instead:
`curl -XPOST localhost:8879/dev/token -d '{"sub":"dev|greta"}'`.

## The worker entry

`src/worker.generated.ts` composes `workerDoor` from `@substrat-run/vertical-host/worker-door`,
so a hosted install answers a signed-in request without any auth code of yours. The entry
supplies what is the worker's own: the `AUTH` binding (the tenant's identity directory), how a
request routes to a `(tenant, scope)`, `hostFor`, and the app's `envSpec`. It exports
`IdentityDO`, the Durable Object behind `AUTH`, because workerd resolves a DO class from the
entry module's exports; it is declared as a store in `substrat.runtimeNeeds.stores` beside
`SCOPE` and `SWEEPER`. `door.mount(app)` adds the login round-trip at `/api/auth/*`, who is
signed in at `/api/me`, and the owner seat at `/api/claim-owner`, and the routes in
`src/entry-routes.ts` get the caller's scope stub (`401` when nobody is signed in). The issuer is
the one the dashboard delivers for the install (`substrat:auth`, read through
[`@substrat-run/vertical-auth`](/reference/vertical-auth)'s `instanceAuthFor`); the worker holds
no credential store and no dev header. `door.platform` fills the provision, configure and delete
hooks of `mountPlatformSurface`, including seating the first owner.

To change what the entry does, change the declaration and run `substrat entry` again, never the
file: a hand edit is what `substrat entry --check` and the platform build refuse. The optional
fields of `substrat.entry` (a `join` operation, a `door` module, open sign-up, and the rest) are
listed under [`substrat entry`](/reference/cli#entry).

**Member invites** are a door option. Name `invites` in a `door` module and the door mounts
`POST /api/member-invites` (`{ email, roleKey }`) and
`POST /api/member-invites/:principal/withdraw`. A person a member invite names is admitted by the
address their issuer verified, with no link: the first time they sign in, the door finds the open
invite naming that address, binds them to its principal, and they arrive with its role. The door
sets up the platform's half first, bounded by the inviter's own role, then runs your operation as
the inviter: who may invite is your rule, and the mail it queues says "sign in with this address".
If your operation refuses, the invite is withdrawn. An address has one open invite at a time (a
second is `409`). A withdrawal runs your cancel operation first, as the caller, then takes the
platform's half, so it must succeed for an invite it already withdrew, as a join returns the row
it already wrote. To hand out links instead, name `inviteLinks`: the door mounts the invite-link
routes (`/api/invites`, `/api/accept-invite`), gated by your own `admits` check, and a link naming
an address opens only for a verified holder of it.

The worker's **first** registration is the invocation log, and it must stay first:

```ts
app.use('*', invocationLog<Env>({
  routerSecret: (env) => env.ROUTER_SECRET,
  allowUnsigned: (env) => env.ALLOW_DEV_NODE === 'true',
}));
```

The generated entry always writes it there. A deployed script is stamped by the platform as
well: the upload puts an entry of its own in front of the worker, wrapping it in the same stamp,
and this middleware then steps aside rather than writing a second line. It stays because it is
the explicit, visible form of the stamp, and it is what places the stamp before your routes
wherever the app runs.

[`invocationLog`](/reference/vertical-host#trusting-the-edges) from `@substrat-run/vertical-host` writes one
line per *routed* invocation, stamped with the tenant and scope the router asserted. An
invocation whose assertion it cannot accept — an un-routed local request, a missing, malformed or
unverifiable one — emits no line at all, deliberately: a line with no tenant is one nothing may
show a tenant, and inventing one is the only way this could leak. So an empty local log is the
contract working, not a fault to chase. Cloudflare keys
observability on the worker script, and one script serves every tenant that installed the
app, so this line is the only thing that files your invocations under the tenant they
served — without it the app's Observability page stays empty and says nothing about why. It
must come before every route because Hono runs handlers in registration order and stops at the
one that answers, so a route registered above it is never logged. On the deployed path the stamp
is taken from the *verified* router assertion (`routerSecret`), never from the header — the same
verification the app's own `nodeFor` does, with the same secret, and a failed one writes
nothing. `allowUnsigned` is the local-only exception to that, and the two knobs must be given the
same answers here as in `nodeFor`: it accepts the `x-substrat-*` headers unverified so an
un-routed dev instance still logs, which anywhere a secret is configured would make the tenant a
caller-controlled claim again. Keep it bound to `ALLOW_DEV_NODE`, and keep `ALLOW_DEV_NODE` out of
production. Once the project declares a `substrat.slug`, the boundary lint's rule R10
(`pnpm lint:boundaries`) refuses a missing, late or secretless mount in the entry
`substrat.runtimeNeeds.entry` declares.

## Dependency-free by design

Node built-ins only, no build step, no runtime dependencies — so the initializer can never
break at install time.

::: warning `substrat` on npm is not Substrat
It is an unrelated HTML5 build system published in 2013. Substrat's packages are all under the
[`@substrat-run`](https://www.npmjs.com/org/substrat-run) scope. Never `npm install substrat`.
:::
