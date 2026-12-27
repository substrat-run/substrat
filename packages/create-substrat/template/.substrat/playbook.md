<!-- Adapted by hand from the substrat skill (.claude/skills/substrat/SKILL.md in substrat-run/substrat) — NOT emitted from it. The two diverge on purpose; tools/playbook-sync.mts fails CI when the skill moves so a human ports what belongs here. Edit this file directly. -->
# Playbook — build a vertical on Substrat

The always-on rules live in [`AGENTS.md`](../AGENTS.md); read them first. This playbook is
the **flow**: interview the user, tell them honestly how much of their app already exists, and
**land a design document they can review and approve before a line of code is written** — then
reshape the reference into it. Read the whole thing before starting — both the design gate
(Step 4) and the checkpoints (Step 7) are hard stops.

**The target is a reviewed design, not running code.** Steps 1–2 learn the domain and map it
onto what already exists; Step 3 writes a checked-in `spec/concept.md` in the user's own
vocabulary; Step 4 is a **hard stop** where the user reads and approves it. Only then does Step 5 reshape
the reference into their domain. The design gate (Step 4) is *upstream* of the two code
checkpoints (Step 7) — a user with zero Substrat knowledge gets to say "yes, that's the app I
want" before implementation, not after.

This project ships with a small **working reference vertical** — a bike-repair shop on
`engine-workorder` + `engine-invoicing`, green out of the box (`npm test`). It is your worked
example and your build starting point: once the design is approved you **reshape** it into the
user's domain rather than building from an empty directory. Work in the project root.

---

## Step 1 — Interview

Ask, don't assume. **Three to five questions, conversational, one message.** You are learning
the *shape* of the domain — the answers become the design document (Step 3), so listen for
vocabulary, the cast, and who must be denied what, not just features. **Adapt depth to the
user**: someone who already knows their domain cold needs fewer, sharper questions; someone
thinking out loud needs you to draw the shape out. One flow, not branching tracks — read the
room and dial the teaching up or down.

1. **What are you building, and who uses it?** (the firm, the cast)
2. **What's the thing that moves through the system?** A job, a repair, an inspection, an
   order, a case? What happens to it from start to finish?
3. **Who must be denied what?** The most important question and the one nobody expects.
   Does a customer log in? Should a technician see pricing? This drives the whole
   permission model, and it is what Substrat is *for*.
4. **Does money come out the other end?** Invoice, quote, receipt, nothing?
5. **Anything that must be signed off or checked before a step can happen?**

Don't ask about tech, hosting, or databases yet. If the user already described their app in
detail, skip to Step 2 and confirm your reading of it instead of re-asking.

---

## Step 2 — The coverage map

**This is the most valuable thing you do, and the easiest to get wrong by being
flattering.** Work out what already exists and what the user is actually signing up to build.
Be specific and honest. This analysis is the analytical core of the design document (Step 3) —
sections 3 ("what already exists vs. what's yours") and 4 ("who is denied what") are this map,
written down.

**First, list the engines that actually exist. Do not trust any hard-coded list:**

```sh
npm search @substrat-run --json | grep -E '"name"|"description"'
```

Substrat publishes frequently, so any inventory in a doc goes stale between releases. A
missing engine does not fail loudly — it silently becomes Tier 3, and you hand the user an
estimate for work that already exists. Run the search, then read the `dist/index.d.ts` of
anything relevant.

Coverage has four tiers:

### Tier 0 — the kernel. Always. Free.

Every vertical gets this whether or not it uses a single engine:

- **Tenancy** — tenants and scopes, isolated at the database level. A scope is one
  SQLite/DO database. Cross-tenant access is not a bug you avoid; there is no API for it.
- **Permissions** — roles, grants, entity-narrowed grants, and every decision carries a
  proof path (why it was allowed). **Sharing is a kernel verb, not a table you design**:
  an operation narrows a permission it already holds onto one entity, and withdraws it,
  with `ctx.grant(principal, perm, entityRef)` / `ctx.revoke(principal, perm, entityRef)`
  — entity-required, delegating (re-checks the caller's own decision), transactional with
  the operation. Neither alternative is this: a `ctx.link` edge can be moved
  (`ctx.relink`) but never removed, so it is not a revoke, and org membership is
  revocable but coarse-grained. Never mint an org per domain row to get a revoke.
- **Events + audit** — every mutation emits a kernel-stamped event. Origin fields (tenant,
  scope, actor, time) are stamped by the kernel; your code cannot mislabel one.
- **Migrations** — journaled per module, applied lazily per scope.

This is usually *most of what the user would otherwise build badly*. Say so plainly.

### Tier 1 — engines you compose

Imported directly; their in-scope functions run in **your** transaction. Read each one's
`node_modules/@substrat-run/engine-*/dist/index.d.ts` for the real surface before composing
— in-scope functions, `PERM` keys, and types. Typical examples (verify with the search):

- **`engine-workorder`** — a job with a lifecycle that cannot skip states, plus time and
  material reporting. Note there is **no `workorder/create` operation** — creation goes
  through `createWorkOrder(ctx, …)`, an in-scope function, because the vertical must
  price/label it first. The hole is deliberate: the engine owns the state machine, you own
  vocabulary and pricing.
- **`engine-protocol`** — checklists/inspections with templates, responses, and signatures.
  Contributes a guard predicate so you can declare an operation blocked until signed.
- **`engine-booking`** — reservations. Owns one invariant: concurrent allocations never
  exceed capacity over any overlapping interval. Knows nothing about pricing, opening
  hours, recurrence, or timezones — all vertical policy.
- **`engine-invites`** — how a person joins an org they are not in. Identifiers stored
  hashed and never returned; an invitation confers nothing until accepted. Reach for it
  before hand-rolling any invite flow.
- **`engine-absence`** — leave and absence: leave types, requests that are decided rather
  than simply written, and the balance they draw down (`requestAbsence`, `decideAbsence`,
  `balanceAsOf`, `availability`). Which days count and which year a balance belongs to is
  calendar policy, and calendar policy is yours.
- **`engine-metering`** — metered usage: meters, usage recorded against them, and periods
  closed over them (`configureMeter`, `recordUsage`, `closePeriod`, `usageTotal`). By call
  rather than by event on purpose — you record usage inside the same transaction as the
  work that produced it, so the ledger row and the work commit or roll back together.
  Reach for it before adding a `usage` table and a monthly `SUM` of your own.

### Tier 2 — engines you feed by event

**No import.** You emit; they consume. This is the star topology.

- **`engine-invoicing`** — invoice basis and lines, immutable after export. Consumes
  `workorder.completed`, `commerce.order-placed` **and** `timesheet.period-closed` (a
  closed/approved period of reported time — `closeId`/`customer`/`period`/`billable`/
  `total`, deduped on `closeId`), so an e-commerce or time-reporting vertical that imports
  zero engines still gets invoicing by emitting an event. Its consumer find-or-creates the
  customer's *open* basis and appends. It has **no tax/VAT concept** — say so before an EU
  user discovers it.

### Tier 2b — connectors, for anything off-box

Module code may not touch the network (rule 2), so a third party is reached by a
**connector**: `host.registerConnector(id, eventType, handler, options)`, with retry
policy, timeout, dead letters, and per-connection state. The handler runs *outside* the
scope transaction. Delivery is at-least-once — key a dispatch ledger in connector state and
return early on redelivery. Granting door access twice is harmless; charging a card twice
is not.

### Tier 3 — yours

Vocabulary, price list, screens, roles, and any domain the engines don't own. If the user's
core noun isn't a job/inspection, this is most of the app — **a normal, supported outcome,
not a failure.**

### Deliver it like this

> Your bike shop: a repair is a **work order** — the engine owns its lifecycle, so it can't
> jump from booked to closed. Time and parts reporting: engine. The invoice at the end:
> invoicing, by event — you emit, it listens. **Yours:** bikes, customers, your price list,
> the pricing rule when a repair takes 20 minutes but you bill a minimum hour, and the
> screens. Tenancy, permissions, and the audit trail come from the kernel — including the
> part where a customer logs in and sees *only their own* bikes.

### The honest no

Substrat is the wrong tool for plenty. Say so — it's what makes the yes trustworthy. Bad
fits: single-tenant apps, content/marketing sites, pure CRUD with no permission story,
real-time collaborative editing, analytics workloads, anything where the hard part isn't
*who may do what to which record*. If it's a bad fit, say why, name a better tool, and
stop. Do not scaffold.

---

## Step 3 — Write the design document

**This is the deliverable.** Everything before now was learning; this is where it lands
somewhere the user can hold. Fill in the **checked-in `spec/concept.md`** (the scaffold ships it) — beside
`spec/model.ts`, which is this same design one rung more concrete — in the user's own
vocabulary — no Substrat internals, no decision refs, no cross-references to
platform docs. Someone who has never heard of Substrat must be able to read it and recognise
their own business.

**Top line, verbatim** — the house marker for a pre-code design:

```
Status: draft v0.1 · Last updated: <date> · For review before any code
```

**The layout is fixed by the scaffold**: keep its seven headings and the `substrat:` markers —
purpose and users, roles and permissions, entity model, processes, screens and dashboard,
decisions log, open questions. Roles, entities and processes are generated from the code
(Step 5); what follows describes the authored parts, and the denials preview below is prose that
sits beside the generated roles table, not instead of it.

**The template** — the coverage map (Step 2) is sections 3–4, already done; the rest is the
interview written down. Two sections deliberately *preview* the code checkpoints of Step 7 in
plain language, so nothing there is a surprise:

1. **What we're building & who uses it** — the firm and the cast, one paragraph.
2. **The thing that moves through the system** — the core noun and its lifecycle
   (the states it passes through, and which transitions must not be skippable).
3. **What already exists vs. what's yours** — the coverage map as tiers: the kernel
   (free), the engines you compose, the connectors, and the Tier-3 vocabulary/pricing/
   screens that are yours. If it's a **bad fit, this is where the honest no lands** — say
   so and stop; do not write the rest.
4. **Who is denied what** — the load-bearing section, and a plain-language *preview of the
   permission diff*: each role and what it can and cannot see. Make two answers impossible
   to miss — **who can see the money, and who can see other customers' data.**
5. **Money & sign-off** — invoice / quote / receipt / none; anything gated on a signature
   or a check before a step can happen.
6. **The cast, roles, and tenancy** — the named roles per persona (roles are the user's
   vocabulary — name them for the persona: `workshop-admin`, not `role_1`). **Two tenants,
   always** — the second exists to be attacked, which is how isolation gets proven rather
   than claimed.
7. **The data we'll store** — the vertical's own tables and fields in plain terms. This
   *previews the migration diff*; migrations are **append-only forever after first ship**,
   so this is the cheap moment to get the shape right. **Every human-readable string the
   design promises on an output artifact needs a named source here** — if §8 shows an
   invoice line saying "Konsulttid Anna", some table in §7 must own that name, because
   principals are ULIDs. A promised name with no source table is a missing table,
   discovered at build time instead of in this review.
8. **The scenario the test will replay** — the happy path plus the denials that prove
   isolation (wrong role denied, customer A sees theirs and customer B sees nothing, a
   cross-tenant attacker gets nothing).
9. **Open decisions** — each with a **recommended default**, so the user chooses rather
   than specifies:
   - **Auth.** Local dev signs in at `@substrat-run/dev-issuer`, a real OIDC provider you
     authenticate with by picking a name — so the local login is already the production
     flow, and there is no dev-only auth path to unpick later. Real auth still gates
     *exposing* the app, not *building* it, and the hosted worker resolves nobody until you
     wire its seam; if the app will be deployed for real users, do that from the start: the standard is a **separate OIDC issuer**
     (an Auth Server app in the same team, or an external issuer — Supabase/Auth0/
     Keycloak), never per-app credential storage. The vertical is a pure OIDC **relying
     party**: depend on `@substrat-run/vertical-auth`, bind its `IdentityDO` (the
     `sub → principal` directory, TOFU owner claim, invites) as a third DO store, read the
     platform-delivered `substrat:auth` config per scope (`authWiring`), and build
     `oidcRpAuthProvider` per request — see https://substrat.net/concepts/identity. The
     dashboard's New-app **Identity** section does the automatic half (dynamic client
     registration at the issuer + `/internal/configure` delivery) — but ONLY at app
     creation, and only for verticals that implement this seam. An install created without
     the identity choice stays `builtin`/unwired forever (switching issuers is deliberately
     create-time only); a starter worker whose `authenticatedPrincipal` returns null answers
     401 to everything deployed, however many auth servers exist in the team.
   - **Deploy or stay local.** Local-first is a legitimate endpoint; default to it.
10. **Out of scope / deferred** — what you are deliberately not building, so the review is
    about a bounded thing.

End with a short **"Review questions for the human"** block (2–3 questions) — the things the
user must actively confirm, not rubber-stamp.

---

## Step 4 — The design gate. STOP HERE.

**Present the design document and wait for approval. Do not reshape the reference, do not
write code.**

This is a *human* gate, and it is the whole point: it happens **before** any code, upstream of
the two implementation checkpoints in Step 7. Walk the user through section 4 ("who is denied
what") in **their own vocabulary** until they can answer, without your help: *who can see the
money, and who can see other customers' data?*

**A gate assumes a competent reviewer.** If the user cannot evaluate the permission preview,
say so rather than letting them wave it through — a design nobody understands is theater, and
reproduces exactly the failure Substrat exists to prevent. Iterate the document until they
can, and only then take explicit approval.

**A change to a vertical that already has a `model.json`** goes through this same gate, and what
the gate shows is the **concept delta**, not prose. Declare the change in `spec/model.ts` and
its roles only — no handler, no screen — re-emit the artifacts, and run `substrat plan`. It
prints the entities added, changed and removed (the model before and after), the lifecycle
changes with the operation that triggers each transition, the permission-diff table, the
spec-version impact (patch / minor / major, from the same classifier `substrat changeset`
uses), and the decisions-log entry approval would write. Show it to the user as printed, walk
them through it in their vocabulary, and **stop**. Only once they approve, run the
`substrat plan --approve <digest> --by "<their name>" --why "<their reason>"` line it printed:
that records the approval in the Decisions log of `spec/concept.md`. Never run `--approve`
on your own judgement, and if the model moves after they read it, show the delta again — the
old digest is refused.

Approval of the design is what unlocks Step 5. Until you have it, you are still in design.

---

## Step 5 — Declare the model

The design is approved. Before reshaping any code, declare **what exists** in
`spec/model.ts`: entities, the operations over them, and the permissions those operations
check. One TypeScript module, and the compiler checks the joins between them.

```ts
import { defineEntities, defineOperations, emitModel } from '@substrat-run/contracts';
import { z } from '@substrat-run/contracts';

export const entities = defineEntities({
  customer: {
    table: 'acme_customers',
    fields: z.object({ id: z.string(), number: z.string(), name: z.string() }),
    key: ['number'],
    erasable: ['name'],
  },
  site: { table: 'acme_sites', fields: z.object({ id: z.string(), customer_id: z.string() }), parents: ['customer'] },
});

export const PERMISSIONS = ['customer:manage'] as const;

export const operations = defineOperations(entities, PERMISSIONS)({
  'acme/create-customer': {
    summary: 'Register a customer',
    permission: 'customer:manage',
    input: z.object({ number: z.string(), name: z.string() }),
    output: entities.customer.fields,
    emits: { entity: 'customer', entityIdFrom: 'id', type: 'acme.customer-created', schemaVersion: 1, piiClass: 'none' },
  },
});

export const model = emitModel(entities);
```

These are compile errors, not lints: a `parents` naming no entity, a `permission` that is
not declared, an `entityIdFrom` naming no field of that operation's `output`, a `payload`
carrying a field the entity marks `erasable` or `outsideText`, a `{var}` in an HTTP path that
names no input field. All before a handler exists. Mark `outsideText` on any column whose value
a customer, a remote system or an inbound header writes and that is not personal data (an error
a provider returned, a subject line, a fetched document): it may sit on its row, never on an event.

Field names mirror the SQL columns, snake_case included — a prettier naming here is a second
description of the same rows. Not every table is an entity: an entity is something the
platform can point at (attachments hang off one, grants narrow to one, events are about one).

`primaryKey` defaults to `['id']` — declare it where the identity is something else. The side
table you add for extra data on an engine's entity is keyed by *that engine's id*
(`primaryKey: ['workorder_id']`); its identity IS the work order's, and an `id` of its own
would permit two side rows for one work order. A value-keyed table is keyed by its values
(`primaryKey: ['customer_id', 'year', 'month']`). It is separate from `key`, which is an
additional uniqueness rule — a table legitimately has both. An entity with neither an `id`
field nor a `primaryKey` is refused rather than emitted without one.

A **composite** key means the entity cannot be pointed at: attachments, grants, link edges
and event subjects all need one id, so naming such an entity in `parents`,
`attachmentTargets`, `relations`, `emits.entity` or a narrowed `permission.entity` is a
compile error. It is still a full model member with migrations and a row type. A
single-column key that is not called `id` stays fully pointable.

**Run `substrat concept sync` after every change to the model.** It reads `model.json` beside
`package.json`, which a scaffold does not write for you: write the exported model there
(`JSON.stringify(<your emitModel result>, null, 2)`) first. Sync then rewrites the entity and
process regions of `spec/concept.md` between the `<!-- substrat:entities -->` and
`<!-- substrat:processes -->` markers (a Mermaid ER diagram, and one state diagram per lifecycle).
The roles region is filled from a `PERMISSIONS.md` beside `model.json`; a scaffold has no command
that writes one, so until it does the region says so and the roles live in your own prose. Never
edit between the markers by hand, and run `substrat concept sync --check` before you hand the
design over: it exits 1 while a region is stale. **Write the decisions-log entry yourself**, in
the document's *Decisions log* section on every change to the model or a permission: the date,
what changed, and why. No tool in a scaffold enforces it, so the reviewer reading the diff is the
gate.

Behaviour stays prose in `spec/concept.md`. Inventing a way to declare a state *transition*
means the boundary slipped.

Full reference: https://substrat.net/concepts/model

**Do not edit `spec/model.ts` while reshaping the code.** If a handler cannot return what the
model declares, that is real information — say so and stop, rather than reshaping the model
to make the build pass.

---

## Step 6 — Reshape the reference

The design is approved. The scaffold already contains a working vertical in `src/` + `test/` —
the bike-repair shop. **Read it first** (it is your reference: the real, green implementation of
every pattern this step describes), then reshape it into the user's domain from the approved
`spec/concept.md`:

- **Rename the vocabulary** — `shop_customers`/`shop_bikes` → the user's nouns, the `shop/*`
  operation names, the roles, the price-list shape. If the user's core noun maps onto a work
  order (a repair, a job, an inspection, a case), most of the structure carries over
  unchanged and you are editing labels and the pricing rule.
- **Keep the load-bearing patterns** — the permission check as every operation's first line,
  the pricing moment, the portal proof-walk, the two-tenant seed, the pinned-message
  denials. These are what make it a Substrat vertical rather than a CRUD app; the reference
  demonstrates each one working.
- **Drop what the domain doesn't need, add its own tables** for anything the engines don't
  own. If the user's core noun *isn't* work-order-shaped, you may replace more of `src/` —
  but the seed/server/test scaffolding and the layout still hold.
- **Re-run the gates as you go** (Step 6) — the reference is green, so any red is something
  you just changed.

The dependencies are already wired in `package.json` (the `@substrat-run/*` packages, `hono`,
`better-sqlite3`; engines added as needed). If you compose a **different** engine, add it and
read its surface — the engines are self-describing:
`node_modules/@substrat-run/engine-*/dist/index.d.ts` is the reference; never guess at it.

**Do NOT add `zod` as a dependency, and never `import { z } from 'zod'`** (rule 10). Import
everything from contracts:

```ts
import { z, entityRef, money, moduleManifest } from '@substrat-run/contracts';
```

**After install, the engines are self-describing — read them.** Do not guess at their
surface: `node_modules/@substrat-run/engine-*/dist/index.d.ts` is the reference.

### `src/manifest.ts`, `src/migrations.ts`, `src/module.ts`

Three separate files. `manifest.ts` holds the `PERM` consts + `moduleManifest.parse`,
`migrations.ts` exports the `SqlMigration[]`, `module.ts` imports both and holds only the
operations + the `ModuleRegistration`. Keep the split — the linter and tests expect it.

- `moduleManifest.parse({ … })` — id, version, `kernelContract: '^0.0.1'`, `permissions`
  (key + human description; these feed the permission diff), `events` emits/consumes,
  `attachmentTargets`, `entityRelations`, `entitlementKey`.
- **`entityRelations` must declare every edge you traverse** — your own (`bike → customer`)
  and the ones the engine makes on your behalf (`workorder → bike`). The adapter rejects a
  `ctx.link` for an undeclared edge. This is also what makes the portal proof-walk reach
  the customer.
- Migrations: `SqlMigration[]`, tables prefixed `<vertical>_`, TEXT ids, ISO-8601 TEXT
  timestamps, money/decimals as TEXT. **Append-only forever after first ship.**
- Operations: first line is always `assertAllowed(await ctx.check(PERM))`.
  `ctx.link(child, parent)` when creating related entities.
- **Handlers do not hand-parse their input.** The module binds its handlers with
  `...operationsFor(<vertical>Operations)({ … })`, which hands the host the declared schemas
  with them, and the host parses every invocation against them before the guards and the
  handler run — on every path in (HTTP, test, seed, schedule). The reference module already
  does this; keep it. An inline `z.object(…).parse(input)` at the top of a handler is a
  second description of a schema the model already declares, and it only covers the paths
  that happen to reach that handler.
- **Time comes from `ctx.now()`.** Module code has no other clock; `new Date()` and
  `Date.now()` are banned exactly like `node:*`. It is the same instant for the whole
  invocation, so your rows and the events announcing them agree about when.
- **The pricing moment is the pattern to copy**: read the engine's reported lines with
  `getReportedLines(ctx, orderId)` → apply the vertical's price list → call the engine's
  `completeWorkOrder`. One transaction, invariants intact.
- **Swallowing an engine error requires `ctx.atomic`.** An engine call composed inside your
  transaction has no boundary of its own, so a `catch` that handles the failure and carries
  on leaves you holding its partial writes — the rows its invariants were protecting — and
  then commits them. Wrap it instead:

  ```ts
  try {
    await ctx.atomic(() => completeWorkOrder(ctx, { orderId, billable }));
  } catch {
    // the engine's rows, events, links and grants are all gone; your own writes
    // survive, and the operation still commits once
  }
  ```

  A succeeded `ctx.atomic` is still provisional: if the operation later throws, its writes
  go too. Sub-transactions nest but must not interleave — starting two concurrently throws.
  The line is whether the failure still reaches the caller. A catch that **swallows** an
  engine error — one that does not rethrow — is what needs the boundary, and outside
  `ctx.atomic` `boundary-lint` rejects it with no escape hatch. A catch that always
  rethrows (`catch (e) { log(e); throw e }`) needs nothing, and neither does
  `try`/`finally` with no `catch`: the operation still fails and the whole transaction
  rolls back, which is already the outcome the rule protects. Reach for `ctx.atomic` when
  you intend to *continue* past the failure.
- Portal listing: iterate and `ctx.check(perm, entityRef)` **per entity** — a proof walk,
  not UI filtering.
- **An entity's history is `readTimeline(ctx, entity, input)` from `@substrat-run/kernel`** —
  not a `SELECT` against `_substrat_outbox`. Reading the spine is allowed (writes to
  `_substrat_*` are not); hand-writing the query is what goes wrong. It returns
  `{ entries, nextCursor }` with `{ id, type, occurredAt, actor }` per entry, and it exists
  to close two traps: `actor` is stored as JSON over a union — a principal is `"01J…"`
  *with quotes*, so a raw `SELECT actor` is a string that resolves against no one — and
  the cursor must be the event `id`, never `occurred_at`, which is identical across every
  event a single operation emits. Your permission check stays your line, above the call.
  `readHistory` is the same walk plus the payload, the permissions that authorized the
  write — each with the grant it resolved through, `null` for a row written before that
  was recorded, which is not the same fact as `[]` — and the PII classification,
  `piiClass` with the `subjectId` it is keyed by, so a renderer can decide whether an
  entry is safe to show before it shows it. `subjectId` is null when `piiClass` is
  `none`, and the payload is `null` after that subject's erasure, which is a supported
  answer to render rather than an error.

### `src/seed.ts`

`new SqliteScopeHost({ dir })`, then `registerModule` per engine + the vertical. The control
plane comes first and is audited:

```ts
host.admin.createTenant(actor, { id: tenant, slug: 'acme', name: 'Acme' });
host.admin.grantEntitlement(actor, tenant, '<entitlementKey>');   // per module
await host.provisionScope(actor, { tenantId: tenant, scopeId: scope, jurisdiction: 'eu' });
```

Define roles **per tenant** from the engines' `PERM` + your keys, assign them, create seed
entities via `stub.invoke` (**never raw SQL**), give portal principals entity-narrowed
grants. Make it idempotent. Seed-time grants are the platform actor's verb; sharing a
**user** initiates at runtime is `ctx.grant` / `ctx.revoke` inside an operation (see the
`AGENTS.md` section on sharing, and the [todo demo](https://github.com/substrat-run/substrat/tree/main/demos/todo)'s
`src/module.ts` for the two calls in place).

### `test/scenario.test.ts`

Replay the domain scenario headlessly against a temp dir. **The denial assertions are the
whole point:**

```ts
await expect(host.getScope(mallory, t2, s1)).rejects.toThrow(/unknown scope/);   // wrong pair
const m = await host.getScope(mallory, t1, s1);                                  // right pair, no tuples
await expect(m.invoke('workorder/list')).rejects.toThrow(/permission denied/);
```

Cover: happy path → wrong-role denied → portal isolation (customer A sees theirs, B sees
nothing) → cross-tenant attacker denied → pricing exact to the öre → the state machine
refusing to skip. Never write a bare `.rejects.toThrow()` — pin the message, and pair every
closed-door assertion with a control proving a neighbouring door is still open.

---

## Step 7 — Run it

Build confidence in this order, and **show the user the output of each**:

```sh
pnpm install
pnpm test                        # the scenario, including the denials
npx @substrat-run/boundary-lint  # the layer rules
pnpm dev                         # API on :8891 (PORT=… WEB_PORT=… to move it)
```

Then **actually exercise it** — don't just report that the server started. A green scenario
test never touches `server.ts`, its routes, or the login, so it can be green while the app
is broken. Drive the real flow with curl (create → assign → start → report → complete) as
two personas, so a denial lands as a denial. Get a session without a browser by minting a
token at the issuer — `curl -XPOST localhost:8879/dev/token -d '{"sub":"dev|greta"}'` — and
sending it as `Authorization: Bearer …`. The moment the attack fails is the demo; make sure
the user sees it.

If they want a UI, scaffold a minimal Vite + React app under `app/`, wrapped in
`<sub-auth-gate>` from `@substrat-run/elements`: it reads `/api/me` and shows each of signed out,
signed in, and signed in without access here (`unbound: true` in `src/door.ts` is what lets the
read tell the last two apart). Never a bare sign-in button: a person whose sign-in gives them no
seat here is sent to the issuer and signed straight back in. Ask first — it roughly doubles the
work.

**Its pages call the API through a generated client, never a `fetch` you write.** Every operation
with an `http` binding becomes a typed method. Declare it, run `npx substrat client`, and commit
the file:

```jsonc
"substrat": {
  "client": {
    "model": ["src/entities.ts", "src/operations.ts"],
    "entities": "bikeShopEntities",
    // the same bags `substrat.entry.operations` names
    "operations": ["bikeShopOperations", "bikeShopEngineRoutes", "bikeShopInvoicingRoutes"],
    "out": "app/src/api.generated.ts",
    "name": "BikeShop"
  }
}
```

```ts
import { createClient } from './api.generated';
const api = createClient();
const page = await api.listCustomers();   // page.entries, and api.follow(page.next) for the rest
```

**A page that shows data names the reads it shows, and stays current by itself.** The generated file
also exports `reads`, one typed entry per declared read, and `@substrat-run/app-client` (add it to
`app/`'s dependencies) asks for a page's reads together, asks again after a write, when the tab is
looked at and every minute, and shows a write before the server has answered. A screen holds no
polling, cache or `fetch` of its own:

```tsx
// app/src/main.tsx, once: start the library over the generated client
import { connect, start } from '@substrat-run/app-client';
import { queryStore } from '@substrat-run/app-client/query';
import { act, useLive } from '@substrat-run/app-client/react';   // `/lit` for a Lit page
import { createClient, reads } from './api.generated';

const api = createClient({ fetch: (input, init) => fetch(input, { credentials: 'same-origin', ...init }) });
start(queryStore(connect(api)));

// in a component
const customers = useLive(reads.listCustomers({}));   // .status, .data, .more()
await act(() => api.createCustomer({ name }));        // every read on the page is asked for again
```

Where the platform's socket is on, the page is told which read to ask for again and leaves it off the
minute timer; where it is not, the timer is what keeps the page current. The page is written the
same either way. See `demos/todo/app/src/api.ts` in the Substrat repository for a worked screen.

Run it again after changing an operation. `npx substrat client --check` says whether the file is
current, so put it beside the other checks in CI. A call written by hand is a second description
of the route: it keeps compiling when a field moves or a list gains pages, and the screen is
wrong with nothing red.

**The same change that creates `app/` declares it** — before a single component is written.
A UI ships as NATIVE assets: `substrat push` runs the declared build, hashes the output and
uploads it to the runtime's own asset store, served from the edge without invoking the
worker. Undeclared, the directory is never built, never uploaded, and the deployed vertical
answers `/api/*` and 404s on `/` — a deploy that looks entirely successful, and a failure no
gate before deploy can see (`pnpm test` never touches `server.ts`, boundary-lint has no
opinion about static files, and a vertical with no UI must legitimately declare no assets).

```jsonc
"substrat": {
  "runtimeNeeds": {
    "entry": "src/worker.generated.ts",
    "build": "vite build app",
    "assets": {
      "directory": "app/dist",
      "notFoundHandling": "single-page-application",   // deep client routes → index.html
      "runWorkerFirst": ["/api/*", "/internal/*"]      // only these reach the worker
    }
  }
}
```

`build` runs before assets are collected, so the directory may be pure build output.
`app/` is part of the app's one pnpm package: its dependencies go in the root
`package.json`, never in an `app/package.json` with a lockfile of its own, which `substrat push`
warns about now and a later version refuses. Never
base64-inline a built `app/dist` into a generated worker module: it costs ~+33 % script size
and a worker invocation per image.

Two more that each fail silently:

- **`runWorkerFirst` must list every worker-owned prefix.** With
  `notFoundHandling: "single-page-application"`, a missing `/api/*` entry answers every API
  call with `index.html` — the app then reports parse errors instead of denials.
- **The app calls its own origin** (the generated client's default, `/api`), never a baked base URL. The Vite
  `proxy` block is a dev-only convenience; `VITE_API_URL` or `localhost:8891` works on the
  author's machine and reaches nothing from a phone.

`substrat push` refuses an `app/` that nothing would serve, so this cannot reach a hostname
undeclared — but the refusal is a backstop, not the instruction. Declare it here.

---

## Step 8 — The two checkpoints. STOP HERE.

**You may never self-approve these. Present them and wait.** The design gate (Step 4) already
took the user's approval of *what* to build; these confirm that the code matches it.

1. **Migration diff** — every new `SqlMigration`, verbatim. Append-only forever once
   shipped, so this is the last cheap moment to change your mind.
2. **Permission diff** — a table: key → description → which roles hold it → why.

| Key | Description | Roles |
|---|---|---|
| `repair:create` | Book a repair for a customer's bike | workshop-admin |
| `workorder:report` | Report time and materials | workshop-admin, mechanic |
| `bike:read-own` | See your own bikes (entity-narrowed) | portal-customer |

**A checkpoint assumes a competent reviewer.** If the user cannot evaluate the table, walk
them through it in their own vocabulary until they can answer: *who can now see the money,
and who can see other tenants' data?* A permission diff nobody understands is theater.

---

## Step 9 — Deploy (optional)

Only if the user asks. Local-first is a legitimate stopping point.

Substrat runs on Cloudflare via `@substrat-run/adapter-cloudflare` (Durable Objects).
**This starter is pushable as scaffolded**: `src/worker.generated.ts` is the deploy entry,
generated from `substrat.entry` in package.json by `substrat entry` (re-emit it after changing
that declaration; never edit it). It is the sandbox-clean shape, with the platform's `/internal/*` management contract already mounted
via `mountPlatformSurface` from `@substrat-run/vertical-host` — you never re-author those
routes), and package.json already carries the `substrat.runtimeNeeds` block the CLI
derives the deploy config from (stores, node-compat, build) — you never author wrangler
config. When you reshape the vertical, keep `src/provision.ts` the single source of
MODULES/ROLES: both the dev server and the worker register from it, so a module added
only in seed.ts would run locally and silently not deploy. The deploy path is the
authenticated CLI, and the author never holds a Cloudflare token:

- `substrat login` / `substrat whoami` — authenticate against the control plane.
- `substrat push` — push the vertical. By default the version is the registry's highest
  semver, patch-bumped; `package.json`'s version is only a **seed for the first push of a
  new slug**, and an explicit `--version` always wins. A **private** (tenant-owned)
  vertical is admitted automatically; a **listed/shared** one waits for staff admission.
- `substrat promote <slug> --channel dev|staging|prod --version … [--ack-permissions]
  [--ack-migrations]` — the owner promotes every channel, prod included, for their own
  private vertical.
- `substrat hostnames bind <slug> --surface <s> [--domain <d>]` — mint a live hostname, or
  record a custom domain pending DNS validation (`substrat hostnames verify`).

**If this vertical has a UI, its `runtimeNeeds.assets` block was written back in Step 7**,
when `app/` was created — that is the one description of it, and it is not repeated here so
the two cannot drift. If you are deploying a vertical scaffolded before that rule existed,
go read it now: an undeclared `app/` deploys clean and 404s at its own hostname. `substrat
push` refuses that push, with the recipe.

**A deploy is not done until the URL serves the app.** Two requests, and show the user both:

```sh
curl -si https://<hostname>/        | head -3   # expect 200 + content-type: text/html
curl -si https://<hostname>/api/me  | head -3   # expect the worker, not index.html
```

Triage a 404 in one request instead of an hour — the two layers fail differently:

| What you see | Where it broke |
|---|---|
| `404` with a Cloudflare body, `/internal/*` answers `403` | the worker ran; assets are undeclared or unbuilt |
| `404` before any worker header | the hostname is not bound to this surface |
| `/api/*` returns HTML | `runWorkerFirst` is missing that prefix |

**Let changesets own the version, and pass it to push explicitly** — the default bump walks
the registry forward on its own, so `package.json` and the registry drift apart within a
few deploys. Set this up when the vertical first deploys:

```sh
pnpm add -D @changesets/cli && npx changeset init
```

Then in `.changeset/config.json` add `"privatePackages": { "version": true, "tag": false }`
(the vertical is a private package, never npm-published), make sure `pnpm-workspace.yaml`
lists `packages: ["."]` so changesets can see the root package, and add the scripts:

```json
"changeset": "changeset",
"release": "pnpm test && pnpm typecheck && pnpm lint:boundaries && changeset version && substrat push --version $(node -p \"require('./package.json').version\") --promote prod"
```

Read the version with `node -p` at that point in the script, not `$npm_package_version` —
the latter is captured before `changeset version` rewrites `package.json`, so it would push
the version you just replaced. Changesets needs a git repo with a commit on the base branch
(`git init -b main`) — a scaffold that isn't a repo yet must init before the first release.

Updates deploy **in place** from one stable script — data carries forward, migrations run
against prod data, backout is a time-boxed PITR rewind.

Before deploying: `substrat entry --check` must pass, so the entry you push is the one your
declarations describe. Sign-in is the platform's door in that entry, so every `/api/*` call is
401 until a person signs in. Never substitute a header that names the
caller: that is a cross-tenant hole with a UI, which is why the starter no longer has one.

---

## Step 10 — Leave the project competent

The next session — in any tool — starts cold. The scaffold already ships `AGENTS.md`,
`CLAUDE.md`, and the Cursor/opencode command stubs, so the rules and this flow survive. Your
job here is to make them *specific to this app*: append the vertical's own vocabulary, cast,
and roles to `AGENTS.md` (it's the file every tool reads), so the next session knows the
domain and not just the framework. Do this before the user comes back.
