# Building on Substrat — agent instructions

This project is a **Substrat app**: a multi-tenant business app built on the
Substrat kernel and its published modules. This file is the always-on constitution — the rules
that hold no matter what you touch. It is read by every AI tool (Claude Code, Cursor,
opencode); do not duplicate it into tool-specific config.

The full build flow — interview, coverage map, a reviewed design document you approve
before any code, then reshape, run, and the checkpoints — is a **playbook**, not always-on
context. Invoke it when you start or extend an app:

- **Claude Code**: `/substrat`
- **Cursor / opencode**: the `new-vertical` command, or read [`.substrat/playbook.md`](.substrat/playbook.md)

Read the playbook before scaffolding. This file is what a session already mid-build
must never violate.

## The mental model

Three layers. You only own the third.

1. **Kernel — free, always.** Tenancy (one scope = one isolated database; there is no
   cross-tenant API), permissions (roles, grants, and a proof path for every decision),
   events + audit (every mutation emits a kernel-stamped event you cannot mislabel),
   migrations (journaled per module, applied lazily per scope).
2. **Published modules — compose or feed.** Headless, own invariants that cannot be violated
   (state machines that can't skip states, append-only entries). You either **compose**
   a published module (import it; its in-scope functions run in *your* transaction) or **feed** it
   (emit a fat event; it consumes — no import). Published modules never import each other. Read a
   published module's real surface from `node_modules/@substrat-run/engine-*/dist/index.d.ts` —
   never guess at it.
3. **Your app — everything a user touches.** Vocabulary, price list, extra fields,
   roles, screens. If your core noun isn't something a published module already owns, this is most
   of the app — a normal, supported outcome.

## Project layout

The linter and tests expect this shape. `manifest`/`migrations`/`module` are **module
code** (the rules below bind them); `seed`/`server` are **harness** (exempt).

```
src/entities.ts        defineEntities — WHAT EXISTS                ← module code
src/operations.ts      defineOperations — the declared surface     ← module code
src/manifest.ts        moduleManifest.parse({…}) + PERM consts   ← module code
src/migrations.ts      the SqlMigration[]                         ← module code
src/module.ts          the handlers, bound to the declaration      ← module code
src/provision.ts       MODULES, ROLES, grant shapes — node-free    ← module code
src/seed.ts            host, tenants, demo cast, seed world        ← harness
src/personas.ts        the dev cast, read by the issuer and the seed ← harness
src/routes.ts          the routes, DERIVED from the operations     ← harness
src/world.ts           the sample world seated by the worker       ← harness
src/worker.generated.ts  the deployable worker, GENERATED from `substrat.entry` ← harness
src/entry-routes.ts    the worker's routes of its own (`/api/invoke`) ← harness
src/door.ts            the door's own options (`unbound`: the three `/api/me` answers) ← harness
test/scenario.test.ts  the scenario — including the denials
test/entities.test.ts  the registry, held to the tables it migrates
test/setup.ts          the 50-byte LIKE/GLOB pattern limit, on by default (vitest setupFiles)
test/sql-limits.test.ts  proves the setupFiles wiring itself — goes red if setup.ts stops running
```

**A new route is an `http` declaration on its operation, never a handler in an
entrypoint.** `src/routes.ts` holds no table: `mountOperations` (from
`@substrat-run/vertical-host`) derives one from the `http` each operation in
`src/operations.ts` declares — method, path, and which input fields the path
carries, compile-checked there — and both `server.ts` and the worker mount that
one derivation, so a route is live on both the moment it is declared. A route
added to only one entrypoint is a surface that works in dev and 404s in production
(or the reverse), which nothing catches until you deploy: the scenario tests call
operations directly and never boot either host. A composed published module's operations
carry no `http` of their own (a published module does not own a URL shape), so the app
binds them with `defineEngineRoutes` beside its own declarations. What an
entrypoint may still own is only what is genuinely its own — building a host,
resolving a caller, and its own auth-shaped routes (`/api/auth/*` and `/api/me`
in dev, `/api/me` in the worker).

`provision.ts` is deliberately node-free: both hosts register from it (the dev
server's SQLite host and the worker's `ScopeDO`), and `substrat push` reads the
permission registry from it (package.json `substrat.permissions`). Roles or
modules defined anywhere else will run locally and silently not deploy.
**The worker is generated, never written.** `src/worker.generated.ts` is emitted from
`substrat.entry` in package.json (the operation bags it mounts, the owner's role, the sample
world, files, and the module of routes of your own) by `substrat entry`, with the
`@substrat-run/model-emit` you pin; `substrat entry --check` says whether it is current. Change
the declaration and re-emit; never edit the file. An operation added to a bag it names is on the
worker with no re-emit. It **mounts** the platform's `/internal/*` management contract via
`mountPlatformSurface` from `@substrat-run/vertical-host` (the routes and the `{ error }`
envelope are authored there, so they can't drift or ship half-done). Sign-in is `workerDoor`,
from `@substrat-run/vertical-host/worker-door`: the issuer the dashboard delivers, the tenant's
identity directory, and the owner seat the first person takes. Every route gets its stub through
`door.scope`, which hands an operation the caller's verified address as `ctx.verifiedEmail`. The
first time a person reaches the scope, the door runs your join if you declare one
(`substrat.entry.join`, an operation taking `{ displayName }`), then gives them every shape your
`permissions` declare `bootstrap` with `holder: 'self'`, once. That is what the seed does
locally, so an app with a join operation declares it there, or a hosted person is never
joined. Anything else you decide about your people, such as member invites by address
(`invites`: the roles, and your own operations to send and cancel one), goes in a module
exporting `DOOR`, named by `substrat.entry.door`. A route an operation cannot express goes in
`src/entry-routes.ts` (`substrat.entry.routes`); it runs as the person signed in. There is no dev
header to forget to turn off.

**A page reads the session before it offers a sign-in, and shows three states.** `src/door.ts`
sets `unbound`, so `/api/me` answers signed in (`{ principal, display, email? }`), signed in
without access here (`{ status: 'no-access', principal: null, display, email? }`), or signed
out (`{ status: 'signed-out' }`), and `{ status: 'needs-setup', … }` while the owner seat is
unclaimed. Offer "sign in" for signed out only: someone the issuer has already signed in who is
sent to sign in again comes straight back, signed in as the same account. Show them who they
are signed in as, with "use another account" (`/api/auth/login?prompt=select_account`) and
"sign out" (`/api/auth/logout?federated`). `<sub-auth-gate>` and `<sub-user-menu>` from
`@substrat-run/elements` do all of it. A sign-in that gives someone no access ends on the
host's own page whatever your pages do; an app that shows that case itself sets
`noAccessPage: false` in `src/door.ts`.

`pnpm dev` runs the generated entry in workerd via
`substrat serve` and starts the local OIDC issuer for sign-in. Set `PORT` to move
the API from 8891 or `ISSUER_PORT` to move the issuer from 8879.

**A UI ships as declared assets.** If `app/` exists, `substrat.runtimeNeeds.assets` must
point at its build output and `runtimeNeeds.build` must produce it — otherwise the deployed
app serves the API and 404s on `/`, with every local gate green. Declare it in the same
change that creates `app/`, not at deploy time. (`substrat push` refuses an undeclared UI,
but by then you are already deploying.)

**Its pages call the API through the generated client.** Declare `substrat.client` (the fields are
in [the CLI reference](https://substrat.net/reference/cli#client)), run `npx substrat client`, and
call `createClient()` from the file it writes. Re-run it when an operation changes; `--check` says
whether it is current. Do not write a `fetch` to your own `/api`: nothing holds it to the model.
A page that shows data names the declared reads it shows (`reads.listCustomers({})` from the same
file) and stays current through `@substrat-run/app-client` (`useLive` / `act`): it asks for them
together and again after a write, so a screen carries no polling or cache of its own.
`.substrat/playbook.md` has the few lines that start it.

Among the hooks `door.platform` passes, **`onConfigure` is the one you must not drop.** It is
how per-instance settings reach the running app: the dashboard's Settings → Env
and Identity tabs POST to `/internal/configure`, and an app that supplies no
hook answers **501** to that call for its whole life — the setting is saved, the
dashboard reports `delivered: false`, and the app never sees it. That includes the
`substrat:auth` issuer choice, i.e. the difference between a working login and
401-on-everything. Deliveries land in the tenant's identity directory, and
`door.settings(env, node)` reads them back. Read settings that way and never off
`env` directly: an `envSpec` default rides as a worker binding shared by
every install of one serving script, so `env.FOO` is the same string for every
tenant no matter what any of them saved. Declare a setting once, in
`src/manifest.ts` (`SHOP_ENV`) — `src/provision.ts` re-exports it as `envSpec`,
which is what `substrat push` uploads; package.json carries no copy.

## Declare what exists, then implement it

An app declares its **entities** and its **operations** in two typed modules, and
the compiler checks the joins between them. This is not documentation of the code —
it is the code's other half, and the reason a whole class of mistake stops being
something a reviewer has to catch.

`src/entities.ts` says what exists. Each entry names the table, the row shape as
`ctx.sql` returns it (snake_case included — a prettier second naming is exactly the
second description this removes), its natural `key`, its `parents` (the permission
walk), and which fields are `erasable`:

```ts
export const bikeShopEntities = defineEntities({
  customer: {
    table: 'shop_customers',
    fields: z.object({ id: z.string(), number: z.string(), name: z.string(), … }),
    key: ['number'],
    erasable: ['name', 'phone'],
  },
  bike: { table: 'shop_bikes', fields: …, parents: ['customer'] },
});
```

Not every table is an entity. An entity is a thing the platform can point AT —
attachments hang off one, grants narrow to one, events are about one. `shop_price_list`
is keyed by article, has no id and is never the subject of an `EntityRef`, so it is
deliberately absent and its shape lives beside the operations that return it.

`src/operations.ts` says what each operation accepts, answers with, and is gated by —
against those entities and a declared list of permission keys:

```ts
export const bikeShopOperations = defineOperations(bikeShopEntities, SHOP_PERMISSIONS)({
  'shop/create-customer': {
    summary: 'Register a workshop customer',
    permission: 'customer:manage',
    input: z.object({ number: z.string().min(1), name: z.string().min(1) }),
    output: bikeShopEntities.customer.fields,   // from the registry, not restated
  },
});
```

Then `src/module.ts` holds only the **bodies**, bound to that declaration:

```ts
const bound = operationsFor(bikeShopOperations)({
  'shop/create-customer': createCustomerOp,
  …
});
export const bikeShopModule: ModuleRegistration = { manifest, migrations, ...bound };
```

Five things are now compile errors at the exact method: a handler whose input
disagrees with the declared `input`, one whose return disagrees with `output`, an
operation declared and not implemented, one implemented and not declared, and one
whose type was thrown away with `as never` or `as any`. The same call hands the host
the schemas it parses with (`operationInputsOf(bikeShopOperations)`), so they are the
ones the declaration states — they cannot drift, because there is only one of them.
A registration takes no other kind of map: a hand-written `operations: { … }` does not
compile, and `boundary-lint` refuses a cast of the whole map.

The permission list works the same way. `SHOP_PERMISSIONS`, the array handed to
`defineOperations`, is also the `keys` that `src/provision.ts` hands
`definePermissions({ modules, roles, entityGrants, keys })` — and `definePermissions`
throws at module load if those keys and `MODULES` disagree in either direction. Hand
both readers the same array; a second copy is a list that drifts.

**A list read must declare `paged`.** `defineOperations` refuses a bare-array `output`
that does not, and it refuses it at module load — so it fires in every build, every
test and every dev server rather than in a lint tool that has to find you. A list
endpoint returning the whole table is a bug with a delay on it: it passes review, it
passes tests, and then one tenant's table gets large. Declare the **entry** as
`output` and let `paged` wrap it; the handler returns `Page<Entry>`, which `pageOf`
builds. Either the kernel composes the walk (`paged: { over: { entity: 'customer',
sortable: ['number'] } }`) or, where it cannot — a kernel table, a per-row permission
walk, a table the registry does not carry — the handler composes its own and names the
field the cursor walks (`paged: { sortKey: 'article' }`). Keyset, never offset: on
live data an offset shifts between requests, so pages drop and duplicate rows.

**A paged read has an HTTP half, and the derived route does it for you.** The
operation answers with a `Page<T>` — it is transport-agnostic, and a test or a seed
must be able to walk a list with no response to read headers off — so the projection
happens at the edge: `mountOperations` forwards the page trio in (`limit`, `cursor`,
`order`, parsed with the platform's own defaults and ceiling) and hands the entries
back as the body with the walk in a `Link` header. Declare `http` on the paged
operation and both halves are there; hand-mount a paged read yourself and you have
to do both by hand — forget the first and the endpoint is pinned to page one no
matter what the operation supports, forget the second and it answers with an
envelope where it used to answer with an array. That is the case for not
hand-mounting anything an operation can declare.

**An operation the model describes completely says who writes its handler.** These
shapes are derivable: a `GET` of one row by its id, a `GET` that is a `paged.over` page of the
entity's own rows behind declared filters, a `PATCH` field bag with `concurrency`, a
`DELETE` of a row nothing declares as parent, a `POST` that inserts a row every column of
which comes from the input, the parent its check narrows to, a minted id or the entity's
declared `stamps`, and, on an entity that declares `archive` or `trash`, its four moves and
its bin. Declare `derive: 'get'` (or `'list'`, `'update'`, `'delete'`, `'create'`,
`'archive'`, `'unarchive'`, `'trash'`, `'restore'`, `'trashed'`) and write no handler:
`operationsFor` leaves it out of the map it requires and supplies the platform's handler,
which checks the declared key first, reads and writes only declared columns and emits the
declared event (the bin is checked row by row instead, and a move's event is the kernel's).
Keep a handler
only with `authored: '<what the derived one would get wrong here>'`. `defineOperations`
refuses at module load a derivable operation that declares neither, a `derive` whose
declaration is not that shape, and an `authored` on an operation nothing could derive.
Each refusal names its remedy.

## The rules (non-negotiable)

**Module code** = everything reachable from a `ModuleRegistration` (operations,
consumers). Rules 1–5 and 12 are enforced mechanically by `boundary-lint`.

1. **Data access is `ctx.sql` only.** Never import `better-sqlite3`, an adapter,
   `node:*`, or `cloudflare:workers` in module code. That last one is not a style rule:
   it exports an ambient `env`, so a single import hands module code every binding and
   secret your worker declares — including its own `SCOPE` Durable Object namespace,
   which reaches *another scope's* data. `ctx.sql` is closed over one scope and cannot.
   Capabilities arrive on `ctx`; `DurableObject` is imported in harness code
   (the worker entry, `*-do.ts`), never here.
2. **No `fetch` / network in module code.** It would hold the scope's transaction open on
   a third party. The sanctioned path is a **connector**: emit a fat event, register a
   handler that runs outside the transaction. An integration is never impossible because
   of this rule — it has an answer.
3. **Never write `_substrat_*` tables.** Reads are fine (timelines are projections);
   writes forge the audit spine. Do the read with `readTimeline` / `readHistory` from
   `@substrat-run/kernel` rather than a `SELECT` of your own: both take an `EntityRef`,
   page like a list read, and decode the envelope for you. `readHistory` also returns the
   payload, the authorization chain (which checks the operation passed, and under which
   grant), the impersonation stamp, the PII class, the `operation` the event was emitted
   from (the exact `invoke()` string) and the `version` the emitting code was deployed as.
   On all but the PII class, a `null` is a *fact* rather than data you failed to fetch —
   the payload was erased, the row predates authorization recording, nobody was
   impersonating, a consumer emitted it (or the row predates the column), no version
   identity was present — so render it as that. `version` comes from the outbox column
   only, never the envelope, so this helper is the one way to join an event to the push
   that wrote it. Neither helper checks a permission; you do, before you call it.
4. **Another module's tables are private.** Never `SELECT` from `workorder_*` etc. — use
   the published module's exported in-scope functions. This is the rule with no runtime equivalent:
   the shortcut *works* and silently welds you to a published module's private schema forever. Need
   extra data on a published module entity? Add **your own side table keyed by the published module's id** —
   never a column upstream.
5. **Time comes from `ctx.now()`.** Module code has no other clock — `new Date()` and
   `Date.now()` are banned exactly like `node:*`. It is the same instant for the whole
   operation, so your rows and the events announcing them agree about when. Store it as
   ISO text, never an epoch integer. Because the host injects the clock, a scenario can
   test elapsed time (`manualClock` from `@substrat-run/kernel`) instead of sleeping or
   shrinking the window to zero — the workaround that proves nothing.
6. **Every operation checks a permission first.** `assertAllowed(await ctx.check(PERM))`
   is the first line.
7. **Every mutation emits a fat event** — a consumer must never need a cross-module read.
8. **Never fork a published module.** Extend by composition. If you must fork, the published module drew its
   line wrong — that's design feedback, not a coding problem.
9. **IDs are `ulid()`. Money is strings** via `@substrat-run/contracts` helpers
   (`moneyOf`, `mulMoney`, `addDecimal`, `compareDecimal`) — never floats.
10. **Web-standard APIs always** — `globalThis.crypto`, `TextEncoder`, `URL`. Never
    hand-roll a hash to dodge an import ban.
11. **Parse, don't trust** — and the **host** is what parses. A module binds its
    handlers with `operationsFor(ops)(…)`, which hands the host the declared schemas with
    them, and every invocation is parsed against them before the guards and the handler,
    on every path in (HTTP, test, seed, schedule). Handlers do not hand-parse; a declared
    input nobody parses stops being possible rather than merely discouraged. Import `z` from
    `@substrat-run/contracts`, **never from `zod`**. Zod schemas don't compose across
    copies or majors; composing a contracts schema into one built from a separate `zod`
    fails at *runtime* (`expected a Zod schema`) with an error pointing nowhere near the
    cause.
12. **A CSV is written by `csvTable(header, rows)`** from `@substrat-run/contracts`, never
    by joining cells with `','`. Excel, LibreOffice and Google Sheets run a cell starting
    with `=`, `+`, `-` or `@` as a formula even when it is quoted, so a name someone typed
    reaches whoever opens the export as a working link. `csvTable` writes it as text.

## Swallowing an error from a published module requires `ctx.atomic`

A call into a published module, composed inside your transaction, has no boundary of its own. A `catch` that
handles the failure and carries on therefore leaves you holding the published module's partial
writes — the rows its invariants were protecting — and then commits them. Give the call a
boundary instead:

```ts
try {
  await ctx.atomic(() => completeWorkOrder(ctx, { orderId, billable }));
} catch {
  // the engine's rows, events, links and grants are all gone; your own writes
  // survive, and the operation still commits once
}
```

A succeeded `ctx.atomic` is still provisional: if the operation later throws, its writes go
too. Sub-transactions nest but must not interleave — starting two concurrently throws.

The line is whether the failure still reaches the caller. A catch that **swallows** a
published module error — one that does not rethrow — is what needs the boundary, and outside
`ctx.atomic` `boundary-lint` rejects it with **no** escape hatch. A catch that always
rethrows (`catch (e) { log(e); throw e }`) needs nothing, and neither does `try`/`finally`
with no `catch`: the operation still fails and the whole transaction rolls back, which is
already the outcome the rule protects. `ctx.atomic` is what you reach for when you intend
to *continue* past the failure.

"Always rethrows" is read literally — the catch's last statement is the `throw`. A `throw`
buried in an `if` block is not that, because the catch runs on past it.

## Declare every link edge

`entityRelations` in the manifest must declare every edge you traverse — both your own
(`bike → customer`) and the ones a published module makes on your behalf (`workorder → bike`). The
adapter **rejects** a `ctx.link` for an undeclared edge, so a missing one fails loudly.
This is also what lets a portal permission-walk reach the owner.

## Sharing is `ctx.grant` / `ctx.revoke`, not a table

When a person shares their own record with another person — and takes them off it again —
the operation narrows a permission it already holds onto that one entity:

```ts
await ctx.grant(principal, PERM.listContribute, listRef(listId));   // share
await ctx.revoke(principal, PERM.listContribute, listRef(listId));  // un-share
```

Entity-required (module code can never write a scope- or tenant-wide grant), delegating
(the caller's own decision on that entity is re-checked, so an operation can never hand out
more than it holds), and transactional with the operation. Every later `ctx.check` reads
the grant, so nothing else has to remember who may touch what.

Neither alternative is this, so you can tell a real absence from this one: a `ctx.link`
edge **can be moved but never removed** (`ctx.relink` replaces one parent with another), so
it is not a revoke, and org membership is revocable but coarse-grained — a whole org, not
one record. Never mint an org per domain row, or a
membership table consulted by hand in every handler, to get a revoke. The two-line
reference is the [todo demo](https://github.com/substrat-run/substrat/tree/main/demos/todo)
(`src/module.ts`, `todo/share-list` and `todo/revoke-share`).

## Calling a language model

Use the platform model host: `createModelHost` from `@substrat-run/vertical-host/model`,
called from a route of your own (`src/entry-routes.ts`) outside any operation. Set `"usesModels": true` under `substrat` in
`package.json` so a push binds `env.AI`, and pass it as `aiBinding`. It runs on platform-held
credentials, so **never add a provider key** to an app. Locally, `substrat dev` gives the
same declaration real Workers AI through your `substrat login`, so a local server passes
`env: process.env` and needs no Cloudflare token either. Reference:
<https://substrat.net/reference/vertical-host> (the `createModelHost` section).

**Check the person, call the model, then save the answer with its usage line.** Every `models.run`
and `models.transcribe` returns a `line` saying what the call used. The platform does not see it
until your app sends it, so pass it to the operation that stores the answer and raise it there, in
the same transaction:

```ts
// the route, with `stub` and `door` from EntryRoutes
// 1. As the person, before the call costs anything. This operation checks that they may ask.
const { prompt } = await (await stub(c)).invoke<{ prompt: string }>('notes/ask', { noteId });
const assistant = await door.service(c, 'assistant');
if (!assistant) throw new HTTPException(503, { message: 'this app has no assistant yet' });
// 2. The call.
const run = await models.run({ spec, attribution, prompt });
// 3. As the app's own assistant: the answer and its line, together.
await assistant.scope.invoke('notes/save-answer', { text: run.text, usage: run.line });

// the operation: `usage` is declared as `modelUsageLine` in its input
assertAllowed(await ctx.check(PERM.answerRecord));
ctx.sql.exec('INSERT INTO notes_answers (id, text) VALUES (?, ?)', [ulid(), input.text]);
ctx.requestPlatform({ kind: MODEL_USAGE_KIND, payload: input.usage });
```

- **Never call the model before a permission check.** Signing in is not a permission. Without step 1,
  anyone signed in can spend the team's money, and a save refused afterwards sends no line.
- **No person's role may hold the key `notes/save-answer` checks.** The platform records the line as
  it was sent, and `POST /api/invoke` reaches every operation, so a person holding that key could
  write the team's usage up or down. Give it to a role of the app's own: name the role in
  `SERVICE_ROLES`, exported from the provision module, and set `"services": "notes:services"` under
  `substrat.entry`. The platform creates the account, and `door.service` acts as it.
- `modelUsageLine` and `MODEL_USAGE_KIND` come from `@substrat-run/contracts`. An app that sends no
  line works, but its model calls are missing from the team's usage. The `tenant` and `scope` in
  `attribution` must be the ones the request is for, or the platform refuses the line.

## The gates — run them, believe them

```sh
npm test                        # the scenario, including the denials
npx @substrat-run/boundary-lint # the layer rules (1–5, 12)
npm run typecheck
npx @substrat-run/cli surface --check  # model.json and PERMISSIONS.md are what the source emits
```

`model.json` and `PERMISSIONS.md` are generated from `src/model.ts` and `src/provision.ts` by
`npx @substrat-run/cli surface`, with the `@substrat-run/model-emit` you pin, and committed. The
platform's build re-emits both from the revision you push and refuses the push when either is
missing or differs by a byte. Change the source, re-emit, commit both; never edit them by hand.

`boundary-lint` exits non-zero if it *couldn't do its job* (no module code found, no
published modules resolvable) — a pass that checked nothing is worse than no linter. Never wave that
through; fix the setup until it can see your code.

A green scenario test does **not** mean the app works: the test calls operations directly
and never exercises `server.ts`, its routes, or the principal picker. Before calling an
app done, boot the server and drive the real flow over HTTP as two personas — one who
should succeed and one who should be denied — and confirm the denial arrives as a denial
(not a generic error).

`.claude/launch.json` is what starts those servers for an agent with a browser pane, and it
declares a **port** — never a path or a query. So the pane opens each server's bare origin,
and no entry can deep-link a page underneath it: reaching one is a navigation you perform
once the preview is up, not something configuration expresses. Do that without being asked.
The page worth opening first on an app that serves the Scalar API reference is
**`/api/docs`** — every operation, rendered from the OpenAPI document the platform serves
beside it at `/api/openapi.json` (derived from the same operations as the routes), on the
app's own origin, so a try-it request carries the session cookie you already have and
a 403 in the playground is the permission system working rather than a broken page.

The `tests` entry is the one whose bare origin shows nothing: the vitest dashboard serves
only the URL it prints when it starts (`UI started at …/__vitest__/?token=…`) and answers a
403 without the token, which guards an API that can write files and run code. Take that URL
from the server's output; never work around the token.

## When it breaks — symptom → fix

Six failures that have each cost someone a day. What makes them expensive is that none of
them names its own cause: the symptom points somewhere other than the fix, so an agent
debugging from first principles walks away from the answer.

| Symptom | Fix |
|---|---|
| `expected a Zod schema` at runtime, pointing nowhere useful | Two copies of Zod. Never add `zod` to `package.json` — import `z` from `@substrat-run/contracts`, so the schema you build and the one the host validates with are the same class. |
| Killing the dev server kills unrelated ones too | `pkill -f 'substrat serve'` matches every Substrat project running on the machine, not just yours. Kill by port instead: `kill $(lsof -ti :<port>)`. |
| Green locally, red in CI, with nothing in the diff that explains it | A warm build output hides it. Delete `dist`, reinstall from the lockfile (`--frozen-lockfile`), and re-run the gates before believing a local green. |
| Signed in, landed back on the app, and it still says "sign in" | The person has no seat here — most often an owner whose sign-in account has another address than the one the app was installed with, so the owner seat reserved for that address stays unclaimed. A page that only offers "sign in" sends them to the issuer, which signs them straight back in. Keep `unbound: true` in `src/door.ts`, show the `no-access` answer (`<sub-auth-gate>` does), and sign in with the account that has the reserved address. |
| Green test suite, broken app | The scenario calls operations directly and never reaches the generated entry, its routes, or the issuer. Boot the server and drive the flow over HTTP as two personas — one who should succeed and one who should be denied. |
| Permission denied after you widened a role | Roles are projected into a scope when that scope is provisioned, from `ROLES` in `src/provision.ts`. An existing scope keeps the projection it was born with — re-provision it (or re-seed onto a fresh data directory), then present the permission diff below. |
| `pnpm install` dies compiling `better-sqlite3` | Take `better-sqlite3` out of `pnpm.onlyBuiltDependencies`. Since 13.x it ships prebuilt binaries and no install script, but it still ships a `binding.gyp` — so an allowlist entry makes pnpm run a `node-gyp rebuild` that nothing here needs. |

## Two human checkpoints — you may never self-approve

Present these and stop:

1. **Migration diff** — every new `SqlMigration`, verbatim. Migrations are append-only
   forever once shipped, so this is the last cheap moment to change your mind.
2. **Permission diff** — a table: key → description → which roles hold it → why. Its
   source is the diff of `PERMISSIONS.md` after you re-emit it. Walk the
   reviewer through it in their own vocabulary until they can answer *who can now see the
   money, and who can see other tenants' data?* A permission diff nobody understands is
   theater — it reproduces the exact failure Substrat exists to prevent.
