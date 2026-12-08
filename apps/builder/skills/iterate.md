# Building well — patterns and truths for the project's whole life

The gates that must pass every turn: `pnpm typecheck`, boundary-lint,
`pnpm lint:tests`, and the test suite (the scenario AND the server smoke —
vitest runs every file under `test/`). The gates only measure what a test drives: green gates over an
undriven surface prove nothing, so every surface you build gets a test the same
turn, never later.

## Code patterns

- Zod comes from `@substrat-run/contracts`, which re-exports it. Importing `z`
  from there is the shortest path and always correct. Declaring `zod` directly
  is fine **and is what every demo and published module does** — but only at the range
  contracts uses (`^4.4.3` today). The hazard is a *second instance*, not a
  direct dependency: a schema built by one copy is not recognised by another, so
  a different major fails at runtime with `expected a Zod schema`, pointing
  nowhere near the cause. Match the range and there is one copy.
- Migrations are append-only forever: never edit a shipped version, only
  append the next entry.
- The **pricing moment**: read the work order's lines (`getReportedLines`) → apply the
  app's price list (minimum-billing, dropped internal articles — whatever
  the concept says) → call the published module's `completeWorkOrder` — one transaction,
  invariants intact.
- A published module's data is reached ONLY through its exported in-scope functions; another
  module's tables are private even for SELECT. Need more fields on one of its
  entities? Add your own side table keyed by its id — never a column
  upstream.
- Portal listing is a proof walk, not UI filtering: iterate candidates and
  `await ctx.check(perm, entityRef)` per entity; entity-narrowed grants plus
  declared `entityRelations` edges make the walk reach the owner.
- Every link edge you traverse must be declared in some registered manifest's
  `entityRelations` — including edges published modules create from refs you hand them.
- User-authored config is DATA, not code: if users shape schema/settings
  (content types, pricing rules), store rows + lazy idempotent defaults behind
  an admin permission — never user input into live DDL.
- Money/decimals are strings via contracts helpers; IDs are `ulid()`; dates
  are ISO-8601 TEXT.
- A CSV export is an operation that returns `csvTable(header, rows)` from
  `@substrat-run/contracts`, never cells joined with `','` in `src/` or `app/`. A
  spreadsheet runs a cell starting with `=`, `+`, `-` or `@` as a formula even when
  quoted; `csvTable` writes it as text. boundary-lint refuses the hand-joined one.

## Typechecking: always through the project's tsconfig

```
pnpm exec tsc -p tsconfig.json --noEmit
```

**Never `tsc <file>`.** Passing a file path makes tsc ignore `tsconfig.json`
entirely — no `moduleResolution`, no `esModuleInterop`, `module` back to its
default — so you get a wall of errors that say nothing about your code. The
classic is `TS1259: can only be default-imported using the esModuleInterop flag`
pointing into a dependency's `.d.cts`.

Those errors are an artifact of how you invoked the compiler. A library's own
types are not broken, and patching one is never the fix: `pnpm patch` here writes
into the monorepo's workspace file, and the tool surface refuses it for that
reason. If the compiler seems to disagree with a dependency, check the invocation
before you believe it.


## test/scenario.test.ts

**Written in the scenario phase, BEFORE this code existed, and not yours to
edit** — the build's job is to make it pass. It is the concept's independent
claim about the app, and a build that may rewrite its own oracle has none. If an
assertion is genuinely wrong, say so and stop rather than softening it;
`pnpm lint:tests` additionally refuses any scenario suite that imports `spec/`,
because a test built from the model cannot disagree with the model.

What it contains, and why each rule earns its place: migrations journal → happy path → **denials hold**
(wrong role; portal isolation between two customers; the cross-tenant attacker's
handle resolves, and every operation behind it is `permission denied`, every walk
empty) → pricing math exact → events
consumed → state machine can't skip. Truths that decide whether it's worth
anything:

- **Never a bare `.rejects.toThrow()`** — pin the message, or a typo'd
  operation name passes as a "denial". Pair every closed-door assertion with a
  control proving a neighbouring door is open, or the test passes just as
  happily with the published module unregistered.
- **Compute money literals with the real helpers** (`mulMoney`/`addDecimal`),
  never by hand: `fromMicro` strips trailing zeros, so 34 894,80 serialises as
  `'34894.8'` — asserting `'34894.80'` fails on a correct number.
- Do not re-test a published module's invariants (state machines, append-only) — verified in
  the module, inherited by you.
- **Principal ids are `ulid()`-minted, never hand-written**: the kernel
  Zod-validates the actor on every invoke/`ctx.emit`, so a readable string like
  `usr-admin-001` fails deep inside the first mutation with a ZodError pointing
  nowhere near the seed. Readability lives in the cast's `name` field, not the id.
- **Grant every permission you check in the same edit that introduces it**: an
  operation whose perm key no role holds fails only at scenario time, as a
  baffling happy-path denial. New `ctx.check(APP_PERM.x)` → `x` appears in a
  role in `ROLES` before the test runs.
- **Qualify every column in a JOIN** (`app_task.id`, never bare `id`): the
  second table's `id` makes SQLite error with "ambiguous column name" — write
  queries qualified from the start rather than after the gate says so.
- **Know which door the denial closes**: an op-level `assertAllowed` THROWS —
  the attacker/wrong-role step asserts the pinned permission-denied rejection.
  Only a portal proof-walk listing (per-entity `ctx.check`) returns a filtered —
  possibly empty — list. Expecting `[]` from a throwing op, or a throw from a
  walk, both read as "access control broken" when the code is right.

## test/server.test.ts

The scenario bypasses HTTP, so this file is the only thing standing between
"gates green" and a server that does not actually serve. Build the same host +
seed the scenario uses (temp dir), construct the Hono app via `mountApi` with
a `resolveStub` defined in the test file, standing in for the login, and drive it
with `app.request(path, { headers })` — no port, no process spawn. That stand-in
stays in the test: `src/` has only the real login. Minimum coverage, one assertion
each:

- happy path: a seeded persona on `POST /api/invoke`, the route the app's `invoke`
  calls, → 200 with a body from the operation (proves boot wiring: host, seed, cast,
  stub, and that the app reaches the server);
- no caller → 401; unknown caller → 401; wrong-role persona on a guarded
  route → 403 (proves the error mapping, not just the kernel);
- a second request sees the first one's write (proves the host is built once
  and persistent — a per-request or `:memory:` host fails exactly here).
