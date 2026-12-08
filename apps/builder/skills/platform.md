# Substrat — what already exists (the coverage map)

Substrat is a multi-tenant kernel plus published modules that own invariants; the
app you are building owns vocabulary, pricing, screens, and roles, and composes a
published module's functions inside its own operations. Five concepts carry it:
a **scope** is one isolated database where operations run and permissions are
checked; a **module** declares entities, operations, events, permissions and
migrations; an **app** is what is deployed, a set of modules (yours and the
published ones you compose) with its scopes and its worker; a **store** is
scope data the platform keeps outside the database (files, a search index); a
**dependency** is the one declared edge between two apps. The code keeps older
names: packages are `@substrat-run/engine-*` and `@substrat-run/vertical-*`, and
fields and directories say `vertical` and `engine`. Type those names exactly as
written. Coverage has four tiers:

**Tier 0, the kernel — always, free.** Tenancy (a scope = one isolated
database; cross-tenant access has no API), permissions (roles, grants,
entity-narrowed grants, every decision carries a proof path), events + audit
(every mutation emits a kernel-stamped event; origin fields cannot be
mislabeled), migrations (journaled per module). This is usually most of what
the builder would otherwise get wrong — say so plainly, even when no published module fits.

A grant cannot be listed, so a concept that shows who something is shared with stores those
shares in its own table. A grant delegates, it never elevates: `ctx.grant` hands out only what its caller
holds on that entity. So sharing a record is an operation the holder calls, never an accept step the invitee
calls (`engine-invites` is for joining an org, not for sharing one record). Someone who has
not joined yet gets an invitation row and an email in that same operation, and a consumer
of the join event makes the share (`todo/invite`, `shareInvitedLists` in `todo` `src/module.ts`). A person's first grant on their
own record is host code: the seed locally, and the worker's door when a hosted person first
signs in, after the join the entry declares (`substrat.entry.join`). That is the normal path,
not a defect in the model.

Someone who is not a member yet cannot sign in to anything: the door answers them 401 until a
member invite names their verified address. So joining a team at a role goes through the door:
the door module names the invite operations (`src/door.ts`, `DOOR: EntryDoor = { invites }`,
declared as `substrat.entry.door`), `src/server.ts` mounts the
same with `members.mount(app, { login, scope: stub, invites })`, and the screen posts
`{ email, roleKey }` to `/api/member-invites`. The door makes the account and its role, runs
the app's `<ns>/invite-member`, and lets the person in when they sign in; a withdrawal
posts to `/api/member-invites/<principal>/withdraw`. The template's `src/server.ts` shows the
dev server's half. Locally, a person signs in through the dev issuer, which offers only
the people in `src/personas.ts`; so the cast holds one person the seed does not link, who gets in
the way anyone does hosted: by being invited. Mark that persona `invited: true` in `src/personas.ts`
(`seatWorld` seats everyone else), and invite them at exactly the `email` their persona carries: the
door admits by the verified address, so an invite to any other address leaves them answered 401.

**Tier 1 — published modules you compose** (imported; their in-scope functions run in
YOUR transaction):

- `engine-workorder` — a job whose lifecycle cannot skip states, plus time and
  material reporting. Operations `workorder/get|list|assign|start|report-time|
  report-material|complete|close`. There is deliberately **no `workorder/create`
  operation**: creation is the in-scope function `createWorkOrder(ctx, …)`,
  because the app must price and label the job first.
- `engine-protocol` — checklists/inspections: templates, responses, signatures.
  Contributes the `protocol/all-signed` guard predicate, so an operation can be
  declared blocked until a protocol is signed.
- `engine-booking` — reservations. Owns exactly one invariant: concurrent
  allocations never exceed a resource's capacity over any overlapping interval.
  States `held → confirmed → in_service → completed` (+ `expired`, `cancelled`,
  `no_show`); holds carry an expiry. `join`/`leave`, `availability()`, `move`,
  typed `SlotUnavailable`. Knows nothing about pricing, opening hours,
  recurrence, or timezones — all app policy. `booking:hold` and
  `booking:confirm` are separate permissions, so an approval workflow is a
  grant shape, not custom logic.
- `engine-invites` — joining an org you are not in. Identifiers are stored
  hashed and never returned (the surface can never answer "is this person on
  the platform"), and an invitation confers nothing until accepted. Use it
  before hand-rolling any invite flow.
- `engine-absence` — leave/absence: an append-only entry ledger over an opaque
  subject ref, balance-as-of-date as a pure fold, per-leave-type balance floor,
  and the request approval state machine as the only mint for bookings and
  reversals ("Hugo came back" is a compensating entry, never an edit). Knows
  nothing about who a subject is, weekends, holidays, accrual formulas, or what
  a leave type means — all app policy. Dates are inclusive calendar days.
- `engine-metering` — usage-based billing's quantity side: configured meters
  (counters sum; gauges sample and carry forward), append-only entries with
  idempotent ingest keyed by (meter, dedupe key), and a period-close whose
  horizon no new entry may land behind. Owns quantities, never prices — no
  currency, rates, or plans; the app prices the fat
  `metering.period-closed` event and can feed invoicing with it (the
  `timesheet.period-closed` hand-off shape).

**Tier 2 — published modules you feed by event** (no import; you emit, they consume):

- `engine-invoicing` — invoice basis + lines, immutable after export. Consumes
  `workorder.completed`, `commerce.order-placed`, and `timesheet.period-closed`.
  Its consumer find-or-creates the customer's open basis and appends — the
  monthly-accrual model, free. Ignores orders with `paymentMethod !== 'invoice'`.
  **No tax/VAT concept** — say so before an EU builder discovers it.

**Tier 2b — connectors** for anything off-box (module code may not touch the
network): the platform reaches third parties through connector handlers that
run outside the scope transaction, with retry/timeout/dead-letter policy.
`connector-scrive` (Scrive eSign / Swedish BankID, driven by
`protocol.signatures-requested`) exists today. Never conclude an integration is
impossible because module code can't fetch — connectors are the answer.

**Tier 3 — yours**: vocabulary, price list, screens, roles, and any domain the
published modules don't own. If the core noun isn't job/inspection/booking-shaped, most
of the app is Tier 3 — a normal, supported outcome, not a failure.

This inventory can go stale; the published modules are self-describing. After
`pnpm install`, ground truth for one's exports is
`node_modules/@substrat-run/engine-<name>/dist/index.d.ts`. For the host, seed and
provisioning API, the reference apps (`read_reference`) are the ground truth —
read it, not the kernel's declarations.
