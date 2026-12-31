---
description: "Published modules and apps join a scope host the same way — as modules bundling a manifest, migrations, operations and consumers. Covers envSpec, schedules, freshness, and attachment contracts."
---

# Modules & the manifest

Published modules and apps join a scope host the same way: as **modules**. A module is one
registration object bundling a manifest, migrations, operations, the schemas and
preconditions the host enforces around them, and event consumers:

```ts
import { operationsFor, type ModuleRegistration } from '@substrat-run/kernel';

const registration: ModuleRegistration = {
  manifest,      // self-describing metadata (validated Zod document)
  migrations,    // ordered SQL, journaled per module, applied lazily per scope
  // 'workorder/get' → handler, held to the declaration — plus, derived from the same
  // declaration: name → input schema, name → If-Match target, the idempotency opt-outs
  ...operationsFor(workorderOperations)({ 'workorder/get': getOp, /* … */ }),
  consumers,     // 'workorder.completed' → handler
};

host.registerModule(registration);
```

The maps beside the handlers are derived from the declared operation surface rather than
written a second time — see [the parse the host owns](#the-parse-the-host-owns).

## The manifest

::: info Target architecture
This page describes what runs today. The fields that describe another app (`peers`, `provides` and
`requires`, the exported and consumed events) are to be replaced by one dependency. All of them
work today, and a manifest written now is written with them.
[What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency).
:::

The manifest is what makes a module **self-describing** — to the kernel that loads it,
to the app shell that renders it, and to the agents that build on it. It's a Zod-validated
document (`moduleManifest` in `@substrat-run/contracts`):

```ts
export const workorderManifest = moduleManifest.parse({
  id: '@substrat-run/engine-workorder',
  version: '0.0.1',
  kernelContract: '^0.0.1',          // semver range of the kernel API it targets
  permissions: [
    { key: 'workorder:create', description: 'Create work orders' },
    // ...
  ],
  events: {
    emits: [{ type: 'workorder.created', schemaVersion: 1 } /* ... */],
    consumes: [],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  attachmentTargets: [{ entityType: 'workorder', readPermission: 'workorder:read' }],
  entityRelations: [{ entityType: 'workorder', parentType: 'facility' }],
  entitlementKey: 'workorder',
  envSpec: [                         // optional: config the deployment must provide
    { key: 'WEBHOOK_SECRET', description: 'Signing secret for inbound webhooks', secret: true },
  ],
  ui: { /* routes, nav, entityViews, widgets */ },
});
```

Field by field:

| Field | What it declares | Who consumes it |
|---|---|---|
| `id`, `version`, `kernelContract` | identity + the kernel API range this module targets | host, tooling |
| `permissions` | every key the module checks, with a description | permission review (the human-readable diff), admin UI, agents |
| `events.emits` / `events.consumes` | the module's event contract, schema-versioned | host wiring, compatibility checks, agents |
| `events.exports` / `events.consumes[].from` | which events may leave this app, and which other app an import comes from | [cross-app delivery](/concepts/cross-vertical) |
| `peers` | calling apps, their allowed operations and granted permissions | the peer door and provisioning ([peer permissions](/concepts/permissions#another-app-of-the-same-tenant-peers)) |
| `liveTargets` | entity types a change feed may announce, and the read key for each | permission-checked [live updates](/concepts/reads#live-updates) |
| `migrations` | journal location and `compatibleFrom` — the oldest schema this code says it tolerates (the skew window) | review; nothing checks the code against `compatibleFrom` |
| `attachmentTargets` | entity types that accept attachments (documents, comments), and which permission gates reading them | kernel attachment services |
| `entityRelations` | parent edges (`workorder → facility`) that permission flows along | the [permission evaluator](/concepts/permissions) |
| `entitlementKey` | the SKU flag that gates loading this module for a tenant | entitlements / billing |
| `ownerGrants` | permissions a fresh install's owner holds on day one (marketplace install); scope-provisioning apps only | dashboard install, registry |
| `entitlements` | the full entitlement set an install grants (own + composed); absent ⇒ derive from `entitlementKey` | entitlements, registry |
| `provides` / `requires` | named capabilities this app offers or delegates to, such as a connector (`scrive`), wired tenant-side via the connection store. The sign-in issuer is written in `package.json` as `substrat.offers` / `substrat.uses: ["@substrat/oidc-issuer@1"]`, which push carries here as `oidc-issuer`; writing `oidc-issuer` directly still works, with a warning | capability wiring, registry |
| `envSpec` | declared environment variables (label, description, placeholder, `required`, `secret`) a deployment must provide | host/console config forms — carried on the registry (see below) |
| `guards` | manifest-declared operation pre-conditions: a named predicate the kernel runs inside the operation's transaction, before the handler (a throw blocks it) | kernel |
| `schedules` | recurring work — operations the platform invokes on every live scope of this app, on a cadence, under a system actor (a date-triggered business rule) | the platform sweep ([recurring work](#recurring-work-schedules)) |
| `freshness` | freshness expectations — event types this module expects to keep arriving, and how many hours of silence is too many (the alert no error can raise) | the platform sweep ([freshness expectations](#freshness-expectations-freshness)), the dashboard's app page |
| `withdraws` | operation names whose default binding this module suppresses — the name stops resolving, so an app can re-offer the transition behind its own guarded operation | kernel operation resolver |
| `searchables` | entity types and fields to index for search — the kernel derives a per-scope FTS5 index and the triggers that maintain it | kernel ([Reads & scaling](/concepts/reads#finding-a-row-by-what-someone-typed)) |
| `api` | path to the emitted OpenAPI for the module's HTTP surface, if any | tooling / SDK generation |
| `ui` | routes, nav items, entity views, widgets — permission-keyed, composed into the app's screens at build time | app shell |
| `ui.settingsPanels` | permission-keyed settings screens the shell mounts for the app | app shell |

Every field past `entitlementKey` is **optional and additive** (decision 28): a manifest that
omits them still parses, and adding one never breaks an existing module.

## Two manifests: authored in TypeScript, transported as JSON

Worth being precise, because "manifest" names two things. The **module manifest** above is
**TypeScript** — a typed object literal that `moduleManifest.parse(...)` validates. That
`parse` is a correctness gate (a malformed manifest throws at load), *not* a sign you author
JSON: you get full types, autocomplete, and refactoring across every field, and the keys in
`permissions` are the same branded `PermissionKey`s your operations check.

JSON appears in exactly one place — the **deploy manifest**, the envelope `substrat push`
assembles and POSTs to the control plane. It's JSON because it crosses a process and trust
boundary (the builder's CLI → the platform), and the same `deployManifest` schema re-parses it
on the far side. So the shape you *edit* is typed TypeScript; the "one big JSON that gets
parsed" is only the wire form, and only at the boundary where a wire form is unavoidable.

**The permission surface travels in that envelope.** The keys and descriptions, role templates,
and entity-grant *shapes* an app declares are carried in the deploy manifest as a
`registry`, content-hashed as `digests.permission` (D-39). It's derived from the same declared
surface the host registers (`MODULES` + `ROLES` + `ENTITY_GRANTS`), so it cannot drift from what
is enforced, and `PERMISSIONS.md` is the human-readable render of that same surface — the review
artifact for the permission checkpoint. Admission consumes it as a real permission diff between
two versions; any tenant-facing permissions view reads it back. The runtime grant table is
deliberately *not* in it: minted capability grants are scope-local tuples, reached only through
the admin-query RPC.

Two fields deserve special mention:

- **`ui.entityViews`** is the cross-module rendering mechanism: a module that stores an
  opaque `EntityRef` can render the entity's card by looking up the view registered for
  its `entityType` — no imports between published modules.
- **`entitlementKey`** is how the module system turns commercial: enabling a published module for
  a tenant is flipping an entitlement, and the kernel refuses to load what isn't
  entitled.

## Declared environment (`envSpec`)

An app **opts in** to a configuration surface by declaring `envSpec` — the environment
variables a deployment must provide, each self-describing:

```ts
envSpec: [
  { key: 'PUBLIC_ORIGIN', label: 'Issuer origin', description: 'The public URL of this app.',
    placeholder: 'https://app.example.com', required: true, secret: false, group: 'General' },
  { key: 'ADMIN_PASSWORD', label: 'Admin password', description: 'Bootstrap admin password.',
    placeholder: 'at least 8 characters', required: false, secret: true, group: 'Bootstrap' },
]
```

It's optional and additive — an app that declares nothing has no config surface.
`secret: true` marks a value that is **write-only** in any UI (masked, never echoed back) and
delivered as a secret; `group` sections the form; `required` is validated before deploy.

The spec **rides the registry**: when an app is registered (`registerVertical`), its
`envSpec` is stored alongside its slug. So a host or console can render a config form for **any**
registered app — a bundled builtin or a pushed builder app — without loading its
code. That is what makes opt-in a single edit in the manifest: declare `envSpec`, and the
[Dashboard](/platform/dashboard) shows a settings form for the app automatically. It evolves
with the manifest — re-registering an app refreshes its spec.

For a **pushed** app, `substrat push` reads `envSpec` from the app's `package.json`
`substrat` block (the same static, code-free source it reads `slug`/`name` from) and carries
it in the deploy manifest — the CLI never loads the built module, so the declaration must be
readable as data at push time.

::: tip Delivery depends on the app's shape
A **standalone** app (its own worker script) receives these as worker secrets/vars at deploy.
A **hosted** app (one script serving many tenants' scopes) can't use per-app worker
secrets — all its scopes share one script — so it takes per-tenant values through the
per-scope config it reads at runtime.
:::

## Recurring work (`schedules`)

Some business rules have no caller but the passage of time: a contract that becomes
active on its start date, a leave request that can no longer be approved once it has
already begun. The operation is ordinary — idempotent, permission-checked — it just
needs something to invoke it on a cadence. An app declares that in `schedules`:

```ts
schedules: [
  {
    operation: 'hr/expire-stale-requests',   // a registered module/verb operation
    cadence: { everyMinutes: 1440 },          // once a day
    permissions: ['absence:approve'],         // what the operation checks
    // input: { … }                           // optional static input, re-parsed by the op
  },
],
```

A schedule without `input` hands its operation nothing at all. An operation that declares an
input, even an empty `z.object({})`, refuses that on every run: write `input: {}`, or declare
the operation's input optional with `inputOptional: true`. `substrat push` and `push --check`
refuse a schedule whose operation does not accept what it is handed.

The [platform sweep](/concepts/platform#scheduled-work) enumerates every live scope of
the app and invokes the operation on each due one. Two things make it safe to run
unattended:

- **It is attributed to the schedule, never a person.** The invocation runs under a
  **system actor** — the emitted events read as `{ system: '@your/module' }`, not as
  whichever admin happened to be the last human to touch the data. Modelling a nightly
  job as a signed-in user is exactly the audit-trail laundering this exists to avoid.
- **`ctx.check` is still the only gate.** The `permissions` a schedule declares are
  granted to the module's system principal when a scope is provisioned, so the
  operation's own `assertAllowed(await ctx.check(…))` resolves the same way it does for
  any caller — a schedule can do exactly what it declares and no more. Those permissions
  appear in the app's [`PERMISSIONS.md`](/concepts/permissions#from-declaration-to-enforcement)
  under a *Scheduled work* section, so widening what a schedule may do lands in the
  reviewed diff.

**Turning a scope's schedules off** is a platform operator's switch, not something the
app does: `revokeFromSystem` switches off every schedule one module has on one scope
and revokes the module's system grants there. `restoreToSystem` switches them back on. Both
calls are audited with a reason: an intent row, then the outcome, paired by the `operationId`
the call answers with. If the outcome row cannot be written, the call still answers what the
switch did (a switch that moved says so in `auditWarning`), and the platform's scheduled pass
closes the intent as `unknown`. While the switch is off, nothing fires. Each schedule is
reported *skipped*, not *failed*, so a switched-off scope makes no noise, and a due schedule
fires on the first pass after the restore.

The switch holds through a reconcile: while it is off, no system grant is seated for the
module, not even one for a permission a newer version declares. A `grantToSystem` for the
module on that scope is refused. **Restore is the lever; a grant is not.** Restore gives back
exactly the grants the switch took, so a grant revoked separately before the switch was pulled
stays revoked.

The switch also holds through a scope losing its storage. The platform records each switch
outside the scope, so a scope that is wiped and provisioned again, or restored from a backup
taken before the switch was pulled, is switched off again once provisioning has run. That
record only ever switches a module off. If the scope says off and the record says on, the
scope wins, and restore is still the only way back.

`cadence` is a floor, not a guarantee of exact timing: a schedule fires no more often
than `everyMinutes`, and the sweep is what actually runs it (typically every couple of
minutes), so sub-sweep cadences round up. It is optional and additive like every field
past `entitlementKey` — an app that declares none has no recurring work.

::: tip Where it runs
The sweep must run in the app's **own** runtime, where its modules and scope data
live — a node server calls `startPlatformSweeper` at boot, a Cloudflare deployment arms
a `PlatformSweeperDO` alarm. See [the platform sweep](/concepts/platform#scheduled-work).
:::

## Freshness expectations (`freshness`)

A schedule is work that should *happen*; a freshness expectation is an event that should
*keep arriving*. Some failures raise no error at all — a connector poll that quietly stops
finding anything, an upstream that went silent, a webhook nobody re-registered — and the
only symptom is that a scope which used to see a `receipt.landed` every day has not seen
one for a while. An app declares what "a while" is in `freshness`:

```ts
freshness: [
  { eventType: 'receipt.landed', within: { hours: 24 } },
],
```

Each entry names an event type and a window. The [platform sweep](/concepts/platform#scheduled-work)
judges every expectation against the scope's **own outbox** on each pass: the newest
matching event is inside the window (`ok`), outside it (`failed`), or has never been
observed (`skipped`). Verdicts are recorded as `freshness` sweep-run rows, rendered beside
schedule health on the [dashboard](/platform/dashboard)'s app page, and visible to staff
on the [console](/platform/console)'s Sweeps page. A row is written when the verdict
*changes* and on an hourly heartbeat, not on every pass, so a long green run does not
drown the one red row.

Two rules are held at parse time rather than left to the reader:

- **The window is in hours, deliberately.** `within.hours` is a positive integer, and
  there is no minutes form: a freshness window under an hour is a schedule wearing a
  disguise, and the declaration should read the way the alert will ("no `receipt.landed`
  in 26h").
- **The event type must be one this module emits or consumes.** `moduleManifest.parse`
  refuses an `eventType` that is in neither `events.emits` nor `events.consumes`: an
  expectation on a type that can never arrive would read as permanently stale forever, a
  typo becoming a permanent red pill. An app watching a published module's events lists the
  type in `consumes`, which star topology already requires of it. The refusal lands at
  push and at registration, where the message is readable.

Unlike a schedule, a freshness expectation needs **no permission**: it invokes nothing,
and reading the scope's own outbox is not a grant. It is optional and additive like every
field past `entitlementKey` — an app that declares none has no freshness verdicts, and
every earlier manifest still parses.

## Migrations

Migrations are plain SQL, ordered and uniquely versioned per module:

```ts
migrations: [
  { version: '0001-init', sql: `CREATE TABLE workorder_orders ( ... );` },
]
```

Semantics:

- **Applied lazily per scope**, inside the scope's serialization domain, journaled in
  `_substrat_migrations` per (module, version). No global migration step; a scope
  migrates when it wakes.
- **Skew is a normal state.** With thousands of scopes, some will run the old schema for
  a window. `compatibleFrom` declares the oldest schema version the module's code
  tolerates. It is a declaration only: nothing reads it, and no check refuses a
  destructive migration shipped before the window has closed. Expand first and contract in
  a later release; that is yours to hold. The platform does not record which scopes of a
  hosted app have migrated, so nothing tells you that the window has closed either.
- **Migrations are a human checkpoint.** They're deliberately plain SQL so review is
  review, not archaeology.

## Operations, consumers, and in-scope functions

- **`operations`** — the module's invokable surface, as one value `operationsFor` makes:
  - `handlers` — name → handler, namespaced (`'workorder/create'`). Each default binding
    starts with its own permission check.
  - `inputs` — name → the Zod schema the host parses an invocation's input against, before
    the guards and the handler see it.
  - `concurrency` — name → the entity whose version an `If-Match` is compared against, and
    the input field carrying its id. The host compares, between `BEGIN` and the guards; a
    precondition a handler evaluates is a precondition a handler can forget.
  - `idempotencyOptOuts` — the operations that declared `idempotency: false`.
  - `impersonationRefused` — the operations that declared `impersonation: 'refused'`.
  - `queries` — the operations that only read: served by `GET`, or declared `query: true`.
- **`consumers`** — event handlers keyed by event type; the types must appear in
  `manifest.events.consumes`. Idempotency required (at-least-once delivery).
- **In-scope functions** — plain exports (not registered anywhere) that an app's own
  operations can call to compose published module behavior in the same transaction. See
  [Operations & the scope host](/concepts/scope-host#in-scope-functions-vs-registered-operations).

### The parse the host owns

`operations.inputs` is where **"parse, don't trust" is kept, rather than in every handler**.
The host parses an invocation against the named schema before the guards and the handler
run, on every path in — HTTP, in-process `invoke`, a seed, a schedule — so a handler
receives a value that has already been validated and does not parse again.

```ts
...operationsFor(rallyOperations)({ 'rally/book': bookOp, /* … */ }),
```

The map is derived from the declared operation surface, never written a second time: a
declared `input` that the handler was supposed to re-parse is the same schema stated twice,
and across the fleet the two drifted — rally declared 32 inputs and parsed 2.

The handlers and the maps derived from their declaration arrive together or not at all.
`operations` takes only a `BoundOperations`, which `operationsFor` produces from one
declaration, so a module cannot register its handlers without handing the host the parse,
nor pair them with another declaration's schemas. The other producer is the stated
exception, `undeclaredOperations(reason, handlers)`, for a module with no declared surface:
nothing is parsed for it, and the reason says why. A schema naming an operation nothing binds
is still an error — a schema enforcing nothing while reading as coverage.

## Attachment contracts and opaque refs

The kernel owns no entities, so everything generic binds to an opaque reference:

```ts
type EntityRef = { entityType: string; entityId: string };
```

Attachment contracts (documents, comments, activity, custom fields) attach to an
`EntityRef`; `attachmentTargets` declares which types accept them and which permission
gates access; `visibility` (`'internal' | 'customer'`) classifies every attachment item
so customer-portal exposure is a total, mandatory decision — like `piiClass`, a
classification only works if it was never optional.
