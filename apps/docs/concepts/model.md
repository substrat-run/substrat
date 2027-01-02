# The model

An app's **model** is one TypeScript module — `spec/model.ts` — declaring what exists:
its entities, the operations over them, and the permissions those operations check.

It is not a schema language. It is TypeScript, because the compiler is what checks the joins
between those three things — and those joins are where the defects live.

## What it declares, and what it must not

| tier | contents | written by |
|---|---|---|
| **Declared** | entities, fields, relations, operations, permissions, events, returns, [lifecycles](/concepts/lifecycle) | the model, human-approved |
| **Prose** | pricing, denial reasons, the seed cast | `spec/concept.md` |
| **Emitted** | `model.json`, the manifest's entity fragments, derived permission and event lists | code |
| **Authored** | handler bodies — the business logic | you |

The line: **the model says what exists and what is legal; prose says what to do about it.**

::: warning This page used to say the opposite
Until #844 this table put state machines under *Prose*, and this paragraph read *"if you
find yourself inventing a way to declare a state transition, the boundary has slipped."*

That was wrong in a way the codebase had already demonstrated. Six entities across four
published modules and two demos carried a `status` enum, and every one of them described its
transitions a second time as hand-written guards in operation bodies — held to the enum by
nothing. One published module wrote its state *set* out twice, as two independent `z.enum` literals.
The boundary had not been holding; it had been quietly redrawn at every call site.

What the old line was protecting is still protected, and now explicitly: a lifecycle
declares **which states exist and which operation moves between them**, and it cannot
declare an action, a condition, an effect or a timer. See
[Lifecycles](/concepts/lifecycle#what-a-lifecycle-cannot-say).
:::

There is deliberately **no tenancy annotation**, and there never will be. An operation runs
inside a scope that already *is* a tenant, and `ctx.sql` cannot reach another — so there is
nothing to forget. The best thing a modelling vocabulary can do with a rule is not need to
express it.

## Entities

```ts
import { defineEntities, emitModel } from '@substrat-run/contracts';
import { z } from 'zod';

export const entities = defineEntities({
  customer: {
    table: 'acme_customers',
    fields: z.object({
      id: z.string(),
      number: z.string(),
      name: z.string(),
      created_at: z.string(),
    }),
    key: ['number'],
    erasable: ['name'],
  },
  site: {
    table: 'acme_sites',
    fields: z.object({ id: z.string(), customer_id: z.string(), address: z.string() }),
    parents: ['customer'],
  },
});
```

Field names mirror the SQL columns exactly, snake_case included. A prettier domain naming
here would be a second description of the same rows, and two descriptions are how they come
to disagree.

**Not every table is keyed by `id`.** `primaryKey` defaults to `['id']` and is declared where
the identity is something else — most often the `vertical_` side table the
[composition rules](/guide/agent-rules) prescribe for extra data on a published module's entity:

```ts
// Its identity IS the work order's. An `id` of its own would permit two side rows
// for one work order, which is the thing a primary key exists to prevent.
workorderExt: {
  table: 'vertical_workorder_ext',
  fields: z.object({ workorder_id: z.string(), route_note: z.string().nullable() }),
  primaryKey: ['workorder_id'],
},
// And the ordinary value-keyed shape: one budget per customer per month.
budget: {
  table: 'vertical_time_budget',
  fields: z.object({ customer_id: z.string(), year: z.number(), month: z.number(), hours: z.string() }),
  primaryKey: ['customer_id', 'year', 'month'],
},
```

It stays separate from `key` because SQL's own distinction is the useful one: `primaryKey` is
identity, `key` is an additional uniqueness rule, and a table legitimately has both. An
entity with neither an `id` field nor a `primaryKey` is refused rather than emitted keyless.

An entity is still something the platform can *point at* — attachments hang off one,
[grants](/concepts/permissions) narrow to one, `ctx.link` joins two, an event is about one —
and all of that needs **one** id. So a composite key makes an entity un-pointable, and the
compiler enforces it: `parents`, `attachmentTargets`, `relations`, `emits.entity` and a
narrowed `permission.entity` accept only single-column-keyed entities.

```ts
attachmentTargets: [{ entityType: 'budget', readPermission: 'x:read' }],
//                               ~~~~~~~~
// Type '"budget"' is not assignable to type '"customer" | "ext"'.
```

A composite-keyed table is still a full model member — migrations, a row type, a place in
`model.json`. It is simply not something a grant can narrow to. Note that `ext` above stays
pointable: a single-column key that is not called `id` is still one id.

The rule is derived from the key rather than declared. A `pointable: true` flag would be a
second description of what `primaryKey` already says, and two descriptions are how they come
to disagree.

`parents` is plural and takes an array because `entityRelations` is an **allowlist**: the
kernel accumulates permitted parent types into a set, so an entity legitimately has more
than one.

### Erasure: whose rows these are {#erasure}

`erasable` names the fields an erasure must reach, and keeps them off every event. `erasure`
says whose rows they are, which is what lets a staff-run subject erasure reach the table at
all:

```ts
customer: {
  table: 'acme_customers',
  fields: z.object({ id: z.string(), email: z.string().nullable(), name: z.string() }),
  erasable: ['email', 'name'],
  erasure: { subjects: ['id'] },               // blank the erasable fields, keep the row
},
signup: {
  table: 'acme_signups',
  fields: z.object({ id: z.string(), kind: z.string(), email: z.string() }),
  key: ['kind', 'email'],
  erasable: ['email'],
  erasure: { subjects: ['id'], mode: 'delete' }, // the row IS the person's data
},
rating: {
  table: 'acme_ratings',
  fields: z.object({ order_id: z.string(), comment: z.string().nullable() }),
  primaryKey: ['order_id'],
  erasable: ['comment'],
  erasure: { mode: 'custom' },                  // reached by the module's own hook
},
```

`subjects` names the columns whose value is a data subject's id: a customer's, or a staff
member's principal. A row is theirs when any of those columns equals the id being erased. A
blank writes NULL into a field that admits it and `''` into one that only admits that, and the
model refuses a blank that could not be written, or that would collide on a `key`. Declare
`mode: 'delete'` for those.

`mode: 'custom'` is for a link the row does not hold. The module registers
`onSubjectErased(ctx, { subjectId })` beside its operations. It is synchronous, it runs in
the same transaction as the rest of the erasure, and its `ctx.sql` reaches only the module's
own tables. If it throws, nothing is erased and the erasure can simply be run again, so it must
be safe to run twice.

A module that keeps tables and declares nothing here is named on every receipt: the person's rows there are kept.

An entity with `erasable` fields and no `erasure` is not reached by an erasure. `pnpm lint:model`
warns on it, and every erasure receipt names it.

## Operations

```ts
export const PERMISSIONS = ['customer:manage', 'customer:read'] as const;

export const operations = defineOperations(entities, PERMISSIONS)({
  'acme/create-customer': {
    summary: 'Register a customer',
    permission: 'customer:manage',
    input: z.object({ number: z.string(), name: z.string() }),
    output: entities.customer.fields,
    http: { method: 'POST', path: '/customers' },
    emits: {
      entity: 'customer',
      entityIdFrom: 'id',
      type: 'acme.customer-created',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'number'],
    },
  },
});
```

`input` is a **real Zod object**, not a description of one. That is the whole reason the model
is TypeScript: a schema language would need the shape written twice, and transcription is where
argument names go wrong.

Being real is also what lets the **host** parse with it. Bind your handlers to the declaration
and the registration carries the derived schemas with them, so every invocation is parsed before
your handler runs — over HTTP, from a test, from a seed, from a schedule:

```ts
export const shopModule: ModuleRegistration = {
  manifest: shopManifest,
  ...operationsFor(shopOperations)({ 'shop/checkout': checkoutOp, … }),
};
```

So a handler receives input that has already been parsed: unknown keys are gone, declared
defaults are applied, and a malformed call never reached it. You do not write `.parse()` in the
handler, and a new operation cannot forget to.

Omit `input` entirely for an operation that takes no body.

A `PATCH` route takes a partial update: every body field must be optional, and none may
have a Zod default or prefault. A default turns an omitted field into a supplied value
before the handler sees it. Path parameters may remain required. `defineOperations`
checks this when the module loads; `defineEngineRoutes` checks it when a published module
operation is bound to its final HTTP method. A full replacement belongs on `PUT`.
When a PATCH operation deliberately requires a body field, declare
`patchException: 'reason'` on the operation. The reason must explain why the handler
preserves the other fields, so a reviewer can check the exception against its code.
This declaration check cannot inspect a handler's SQL or prove that an omitted field
is preserved.

### Where `PERMISSIONS` comes from

That array is the one thing in the model written twice: the keys are also declared, with their
prose descriptions, in each module's manifest. It cannot be derived from there — a manifest is
`moduleManifest.parse(…)` output, so every `key` is the branded `PermissionKey` by then and the
literal union `defineOperations` needs is gone.

Hand the **same array** to `definePermissions` as `keys` and the second description stops being
unchecked:

```ts
export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: ENTITY_GRANTS,
  keys: PERMISSIONS,
});
```

It throws when the module loads if the array and the modules disagree in either direction,
naming the extra and missing keys — a key the modules declare but the array omits makes
`defineOperations` reject a permission that really exists, and a key in the array that no
module declares type-checks an operation against a permission nothing can ever grant.
`PermissionKeysOf<typeof permissions>` reads the union back off the result for anywhere else
that wants it.

### Narrowed permissions

A bare `permission: 'customer:manage'` is a **node** check — anyone holding the key anywhere
in the scope passes. An operation about *one* record says so, and there are three ways to
say it, chosen by what the input carries:

```ts
// One entity type, id in a field — the common case.
permission: { key: 'facility:manage', entity: 'facility', idFrom: 'facilityId' },

// More than one type: the TYPE comes from a field too (#890). The admissible types
// are read off that field's own schema — z.enum(['workorder', 'protocol']) — so the
// set is stated once and cannot drift from a second list.
permission: { key: 'workorder:read', entityFrom: 'entityType', idFrom: 'entityId' },

// A whole EntityRef the caller supplies — the engine case (#896). The engine narrows
// to a noun in no registry it can see (absence checks against an HR app's employee),
// so it names the FIELD carrying the ref. A dotted path reaches one level in.
permission: { key: 'absence:read', refFrom: 'subject.ref' },
```

The three are **mutually exclusive at compile time**: `entity` and `entityFrom` cannot
appear together, and `refFrom` admits neither of them nor `idFrom` — a ref already carries
both halves, so a second opinion beside it is a type error rather than a tie-break. When
the id is genuinely not in the input (`set-item-done` takes an item and checks the *list*
it sits on), say `resolved: '<why>'` in place of `idFrom` — still not a node check, and
honest that the handler finds the entity itself. An open `z.string()` behind `entityFrom`
compiles, but the conformance kit reports the operation as undrivable rather than guessing
a type.

### Paged reads

A list operation declares `paged`, and its `output` then carries the **entry** shape — the
platform supplies the envelope. There are two halves, and which one you write depends on
whether the kernel can compose your query.

#### The kernel composes it — `over`

The normal case: the walk runs over one declared entity's table. Name the entity and the
columns a caller may choose from, and the kernel builds the `WHERE`, the `ORDER BY`, the
keyset comparison, the `LIMIT` and the matching `COUNT` — **and provisions the indexes behind
them**, which is why this lives in the kernel and not in a query helper.

```ts
'acme/list-customers': {
  summary: 'Customers, newest first',
  permission: 'customer:read',
  output: entities.customer.fields,   // the ENTRY, not an array
  paged: {
    over: {
      entity: 'customer',
      sortable: ['created_at', 'name'],   // [0] is the default; ?sort= picks
      filterable: ['status'],             // ?status=… , and an index behind it
    },
    order: 'desc',
  },
  http: { method: 'GET', path: '/customers' },
},
```

Your handler asks `ctx.page` for the rows and keeps the projection:

```ts
const page = ctx.page<CustomerRow>('customer', input);
return mapPage(page, (c) => ({ ...c, facilities: facilitiesOf(ctx, c.id) }));
```

`mapPage` re-shapes the entries and leaves the walk alone — the cursor survives it, and so does a
total where you asked for one. Note what the page also bought you: that `facilitiesOf` call now runs
once per customer **on the page**, where an unbounded list ran it once per customer in the scope.

A page with no projection at all, the entity's own rows behind declared filters, is one the
platform writes for you: declare [`derive: 'list'`](#derived) and drop the handler.

Add the manifest fragment once, derived rather than written:

```ts
lists: listsDeclaredBy(acmeOperations, acmeEntities),
```

#### You compose it — `sortKey` {#compose-sortkey}

Some reads cannot be kernel-composed, and saying so is not a failure — it is how the
declaration stays honest. A read over a **kernel table** (`_substrat_outbox`), one whose
`WHERE` is a **correlated subquery**, and one whose visibility is a **per-row permission
walk** all fall here. Declare the entry field your cursor walks and build the query yourself:

```ts
paged: { sortKey: 'article' },
```

```ts
const limit = listLimitOf(input.limit);
const rows = input.cursor
  ? ctx.sql.query<Row>('SELECT * FROM acme_prices WHERE article > ? ORDER BY article LIMIT ?', [input.cursor, limit])
  : ctx.sql.query<Row>('SELECT * FROM acme_prices ORDER BY article LIMIT ?', [limit]);
return pageOf(rows, limit, (row) => row.article);
```

For a writable permission walk, `pageVisible` reads past rows the check refuses until
the page is full or its private, randomly drawn scan budget (1 000–2 000 rows) is spent.
Read-only and copy walks use a fixed 2 000-row budget because they return no cursor at a
budget stop. For a writable walk, a filtered read returns a sealed continuation at the
budget stop, even with no visible entries, so a caller can follow the next `Link` to
reach later visible rows. This budget-stop token is fixed-length and does not expose
the last examined row's id or sort value. A full writable page gets a stateless sealed
continuation from its last visible row. The caller can still observe
that an empty page with a next link passed 1 000–2 000 hidden rows. A short page
with a next link reveals the same range minus its visible entry count;
end-of-walk and variable request timing are also observable (#2074, K-45).

For the third case — a list the handler has **already folded in memory**, because the read
is a projection, a correlated subquery or a join the kernel cannot compose —
`pageOverFold(rows, input, key)` cuts the page off the folded result and hands back the
same `Page<Entry>`. It does not make the read bounded at the database; it bounds what
crosses the seam and gives the caller a cursor, which is what lets a screen stop asking for
the whole table. A read that grows without limit still wants `paged.over` and an index.

**The cursor key must be unique and ordered the same way the SQL is.** A keyset walk
resumes at "the row after this key", so a key that repeats makes the walk skip the rest of
the tie or return it twice. `created_at` is the trap: it comes from `ctx.now()`, which is
stable for the whole invocation, so every row written by one operation carries the identical
instant. Where the ordering column is not unique, make the cursor the **pair** the
`ORDER BY` already uses and join it with `CURSOR_FIELD_SEPARATOR` — a separator chosen
because it cannot occur in an ISO instant, a ULID or a key:

```ts
paged: { sortKey: 'occurredAt' },
```

```ts
return pageOverFold(entries, input, (e) => `${e.occurredAt}${CURSOR_FIELD_SEPARATOR}${e.id}`);
```

`engines/metering` walks `(occurredAt, id)` and `(from, id)` that way. Spell the separator
through the constant, never inline at the call site: the two ends of one cursor cannot then
drift apart, and it appears in a search for "cursor".

#### A list another app copies from — `position` {#list-position}

A paged list is not a snapshot: a row changed after its page was read is wrong in whatever was
built from it, and only the [event stream](/concepts/events#reading-everything-since-a-watermark)
says so. Declare `position: true` on a list that another app starts a copy from, and its **first
page** also carries `position`: where this scope's stream stood when those rows were read. Later
pages carry `null`.

```ts
paged: { over: { entity: 'customer', sortable: ['id'] }, position: true },
```

```ts
const page = ctx.page<CustomerRow>('customer', { ...input, position: true });
```

The reader keeps the first page's `position`, walks the list to its end, and then reads the
events from that position, not from after the walk. A change made during the walk may reach it
twice, in a row and as an event, and never not at all. Whatever operation serves those events
hands the position to `readScopeHistory` as `cursor`. If [retention](/concepts/events#drain) has
removed an event after it by then, the read refuses with `cursor_restart`, and the reader starts
over from the list's first page.

Every page of such a list also carries `rowSequences`, by index beside `entries`: each row's
entity's newest number in its own stream, `0` for one no event has named. A copy keeps it beside
the row, so the first event it takes about the row says whether one was lost after the read.

A handler that composes its own page, or filters it with `pageVisible`, takes the position from
the kernel, **before** it reads any row: `const position = streamPosition(ctx, input)`, and the
numbers over the rows it read: `rowSequencesOf(ctx, 'customer', page.entries.map((r) => r.id))`. Both are
part of the operation's answer, so another app's call and an MCP tool receive it. The HTTP
route does not carry it, since its body is the entries alone. It says when anything last happened
in the scope, also to a caller who may see few of its rows, so declare it where a copy needs it
and nowhere else.

#### What follows from the declaration

- the **handler's return type** becomes `Page<Entry>` — or `CountedPage<Entry>` with
  `total: true`, and `PositionedPage<Entry>` with `position: true` — so declaring `paged` and returning a bare array does not compile;
- **`limit` / `cursor` / `order` / `sort` are supplied by the platform**, not declared per
  operation, so the default page size and the `LIST_PAGE_MAX` ceiling are true of every paged
  read. A request above the ceiling is refused, not silently capped;
- the declared **`order` is the default** a caller gets by naming none — over HTTP, over MCP
  and in process alike — and an explicit `order` still wins;
- the **emitted OpenAPI** grows those parameters, an enum of your `sortable` columns, and one
  query parameter per `filterable` column;
- the **HTTP body is still the entries array** — the walk rides in `Link` and `X-Total-Count`
  headers (#829), so adopting `paged` does not break a client.

Filters are **equality only**. Ranges, `IN`, `LIKE` and boolean composition are where a
filter vocabulary turns into a query language; a read that needs more than equality is an
operation with its own name and its own arguments.

A cursor is **opaque**, and only valid for the sort and order that issued it. **Follow the
`Link` header** — it carries the sort, the order and every filter — rather than assembling
`?cursor=…&sort=…` yourself. A kernel-composed read refuses a cursor replayed under another
sort or order with a `400` whose problem carries `reason: "cursor_restart"`: read the first
page again, without a cursor (K-44).

`total` is opt-in because a keyset page cannot produce one for free: it costs a second
query per request, and it counts the **same filter** the page ran under. That query counts every
row the filter matches, on every page and every refresh, so it costs more as the list grows while
the page itself does not. Declare `total: true` in `paged`, and pass it to `ctx.page`, only where a
screen shows the number, as in `1–20 of 340`. Leave it out of a read that runs in a loop, on a
schedule, or [kept current](/reference/app-client) while a page is open, which counts again at every
refresh. To know whether there is a next page, read the cursor.

See [What a good API looks like](/concepts/api-design#lists-are-pages-not-dumps) for why it
is keyset rather than offset. K-41 records why the kernel owns the composition — the index
behind a declared filter is the part contracts could not have built.

## What the compiler checks

Every one of these is a compile error, not a lint:

- `parents`, `primaryKey`, `key`, `erasable`, `outsideText` and `erasure.subjects` name fields and entities that exist
- entity-pointing positions name a **pointable** entity — one identified by a single column
- `permission` names a **declared** key — a typo becomes a *"Did you mean"* suggestion
- an operation carries `permission` **or** `narrows: { reason }` — never both, never neither
- a narrowed permission is **one** of `{ entity, idFrom }`, `{ entityFrom, idFrom }` or
  `{ refFrom }` — `entity` beside `entityFrom`, or either beside `refFrom`, does not compile
- every `{var}` in an `http` path names a real input field
- **`entityIdFrom` names a field of that operation's `output`** — for a mutation writing a
  *child*, the event is usually about the *parent*, so the id field and the entity differ
- **`paged.sortKey` names a field of that operation's `output`** — same join, same reason: a
  cursor has to name something the entry actually carries
- **`paged.over.sortable` and `filterable` name columns of the named entity** — a typo is a
  compile error listing the columns that do exist, and the entity must be *pointable*, since
  a keyset walk needs one column to break ties on
- **an array output with no `paged`** is refused when the module loads: a list read that
  answers with the whole table is unbounded by construction. An array under `.optional()`,
  `.nullable()`, `.default()`, `.readonly()`, `z.promise()`, a union or intersection, an element
  of a fixed tuple, `z.lazy()` or a pipe's out side is the same array, and so is a `z.record()`,
  `z.map()`, `z.set()`, a tuple with a rest element or an object with a `catchall`. An output the gate
  cannot read — `z.custom()`, `z.instanceof()`, `z.any()`, `z.unknown()`, a transform — is refused
  too, since it could be the whole table. Declare the entry schema and `paged`. An array *inside*
  an object (`z.object({ ids: z.array(…) })`) is not judged
- **`concurrency.over` names the entity the operation `emits` about** — a version is the ULID
  of the last event about the entity, so a guarded write that announces nothing would leave
  both writers' `If-Match` passing and both commits landing; refused at module load
- **a field-bag update declares `concurrency`** — an input with one required field naming
  the row and every other field optional over that entity's own columns is the shape that
  loses updates, and one with no `concurrency` is refused at module load, the same way a
  bare-array list output is. "Naming the row" means the entity's id (`id`, `<entity>Id`, or the
  `idFrom` of a permission narrowed to it) or its natural key. A create has the same shape and
  is not refused: a `derive: 'create'`, or an input carrying neither, adds a row whose id the
  platform mints, so there is no earlier version to overwrite
- **an entity-narrowed check takes its id once**: an operation whose `permission` is
  `{ entity, idFrom }` may not take a second input field that spells the same id, so
  `{ dealId, deal_id }` beside `idFrom: 'dealId'` is refused at module load, and so is `dealId`
  beside `idFrom: 'id'`. Names are compared ignoring case, `_` and `-`. The check reads the field
  `idFrom` names, so anything reading the other one (a derived page filters by it) reads a record
  the caller was never checked on. Take the id once, in the field the path names. A second record
  of the same kind on purpose is named for its role (`targetDealId`) and checked in the handler. A
  bare `id` beside another `idFrom` is not judged, since it is usually a child's id
  (`/lists/{listId}/items/{id}`)
- `piiClass` is required, and anything other than `'none'` requires a `subjectId`, because an
  erasure has to be keyable
- a `payload` cannot carry a field the entity marks `erasable` or `outsideText` — immutable
  events are the one place in a scope an erasure cannot reach, and no cleanup of the row
  reaches them either

`erasable` is the subject's personal data, what an erasure must reach. `outsideText` is text
someone outside the module wrote that is *not* personal data, so it has no erasure to be
reached by: a provider's or a remote site's error, a subject line a sender typed, a fetched
document, a raw header. It may sit on its row and never ride an event.

That check resolves through `emits.entity`, so it is exact: a `name` marked erasable on
`customer` does not wrongly refuse an event about an `office` carrying its own `name`.

## What runtime declaration checks refuse

A `PATCH` route takes a partial update: every body field must be optional, and none may
have a Zod default or prefault. A default turns an omitted field into a supplied value
before the handler sees it. Path parameters may remain required. `defineOperations`
checks this when the module loads; `defineEngineRoutes` checks it when a published module operation
is bound to its final HTTP method. A full replacement belongs on `PUT`. When a PATCH
operation deliberately requires a body field, declare `patchException: 'reason'` on the
operation. The reason must explain why the handler preserves the other fields, so a
reviewer can check the exception against its code. This declaration check cannot inspect
a handler's SQL or prove that an omitted field is preserved.

The walk is about omission: nothing in the schema may give an omitted field, or a partial
object, a value the caller did not send. So it refuses defaults, prefaults and `.catch()`
anywhere in the tree, transforms, preprocessing and codecs, any `.overwrite()` on an object,
array, record, union or intersection, and a schema kind or check kind it does not know. The
input object itself is held to the same rules: it must be a plain `z.object`, and an
`.overwrite()` or `.transform()` on the whole body is refused.
Ordinary normalization of a supplied string is allowed: `.trim()`, `.toLowerCase()`,
`.toUpperCase()` and `.normalize()` on a string field only rewrite what the caller sent, so
`z.string().trim().optional()` passes. Those four are recognized precisely; a custom
`.overwrite()` is arbitrary code and is refused even on a string. Declarative validation
checks such as `.min()`, `.max()` and formats are allowed.

One limit the check cannot close: a `.refine()`, `.superRefine()` or `.check()` callback
receives the parsed value by reference and can mutate it, and nothing at load time can tell
such a callback from a validator. Refusing every callback would refuse legitimate
validation, so they pass the check. Mutating the value inside one is unsupported on a PATCH
input, and keeping those callbacks to validation is the author's responsibility.

## Composing published modules {#composing-engines}

A published module exports its entity registry and its published row schemas. Import them; never
retype a published module's shape. The registries today: `workorderEntities`, `protocolEntities`,
`bookingEntities`, `meteringEntities` (`metering-meter`, `metering-entry`,
`metering-period`) and `invitesEntities`.

```ts
import { protocolEntities, protocolInstanceRow } from '@substrat-run/engine-protocol';
import { workOrder, workorderEntities } from '@substrat-run/engine-workorder';

export const operations = defineOperations(entities, PERMISSIONS, [
  protocolEntities,
  workorderEntities,
])({
  'acme/open-job': {
    summary: 'Open a job and the work order it wraps',
    permission: 'customer:manage',
    input: z.object({ siteId: z.string() }),
    output: workOrder,                       // the engine's PUBLISHED type
    emits: { entity: 'workorder', /* the engine's entity */ … },
  },
});
```

Composing a published module means being gated by the published module's **keys**, not only your own —
`acme/open-job` above may check `workorder:read`, and the work order module is what
declares that key, describes it and owns its meaning. The manifest says so with
`manifestOperations` (#889): descriptions are supplied, the key *set* is derived from what
the operations check, and a key another module owns is listed under
`checksDeclaredElsewhere` rather than restated:

```ts
export const manifest = moduleManifest.parse({
  id: '@acme/vertical', version: '0.1.0', kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.1.0' },
  ...manifestOperations(operations, {
    permissions: { 'customer:manage': 'Open jobs and manage customers' },
    checksDeclaredElsewhere: { 'workorder:read': '@substrat-run/engine-workorder' },
  }),
  ...manifestEntities(entities, {}),
});
```

Both directions are errors at load: a key some operation checks that is neither described
nor listed elsewhere, and a `checksDeclaredElsewhere` entry no operation checks any more.
Without this the two options were both wrong — restate the published module's key (two modules
declaring one key, the prose free to drift) or declare a key of your own that the handler
does not check, which is how Callout's timeline came to tell a technician they could not
read what they read every day (#865).

Two things to know:

**A row is not a return.** `workOrder` is what an operation returns; `workorderRow` is what
the published module stores, and they differ — the row carries `facility_type`/`facility_id` as two
snake_case columns where the published type carries one `EntityRef` in camelCase. Return the
published one.

**Some published modules are composed by event, not by call.** Check whether the published module exports
in-scope functions. `engine-invoicing` exports none — you *emit*, its consumers build the
invoice basis, and you read it back through its operations or by consuming its events. See
[Modules & the manifest](/concepts/modules).

## Binding the handlers

`operationsFor` from `@substrat-run/kernel` holds the handler map to the one your operations
require (`OperationImpl`), and is the drift detector:

```ts
const bound = operationsFor(model.operations)({ … });
export const module: ModuleRegistration = { manifest, migrations, ...bound };
```

Change a declared return and `tsc` names the exact method whose handler no longer agrees. An
operation declared and not implemented — or implemented and not declared, or a handler whose type
was thrown away with `as never` — is an error too. It is the only way to hand a registration a
declared map: `operations` takes a `BoundOperations`, so a hand-written object does not compile,
and `boundary-lint` (R11) refuses a cast of the whole map. A module with no declared surface says
so with `undeclaredOperations(reason, handlers)`.

## Derived handlers {#derived}

Some handlers only restate their declaration: check the key, select the row, answer
`not_found`. Each hand-written copy drifts from the others in small ways, such as a missing
check, a `SELECT *` or a different error. When the model describes an operation completely,
the platform writes its handler. You say so with `derive`, and write no handler:

```ts
'acme/get-customer': {
  summary: 'One customer',
  derive: 'get',
  permission: { key: 'customer:read', entity: 'customer', idFrom: 'customerId' },
  input: z.object({ customerId: z.string() }),
  output: entities.customer.fields,
  http: { method: 'GET', path: '/customers/{customerId}' },
},
```

These shapes are derivable, and each is matched exactly:

| `derive` | The declaration | The handler the platform writes |
|---|---|---|
| `get` | served as `GET`, input is the id alone, output is the entity's own `fields`, emits nothing | the check, then the row by its declared columns, or `not_found` |
| `list` | served as `GET`, `paged.over` the entity, output is its `fields`, emits nothing, every input a declared `filterable` column of the same type — or, on an entity that declares `archive`, an optional `view: z.enum(['active', 'archived'])` | the check, then `ctx.page` with those filters and that view; a check narrowed to a **parent** scopes the page to that parent's rows, through the link column `<parent>_id`, and a parent that does not exist is `not_found` rather than an empty page |
| `update` | served as `PATCH`, narrowed to the row, `concurrency` over it, emits about it, output is its `fields` | absent fields are left alone, `null` clears a nullable column, the entity's updated `stamps` are set to the time and the caller, one event whose payload is the declared fields of the row as written; nothing sent means nothing written and nothing emitted |
| `delete` | served as `DELETE`, narrowed to the row, emits about it, answers `{ id, deleted }`, no entity declares it as parent | removes the row and emits |
| `create` | served as `POST`, emits about the row by its id, output is its `fields`, and every column is filled by exactly one thing the model names (below) | mints the id, inserts, links the row to its parent, emits; with a natural `key`, a row already holding that key is the answer, with no write and no event |
| `archive` · `unarchive` · `trash` · `restore` | served as `POST`, input is the id alone, narrowed to the row under the key the entity declares for that move, answers `entityStateOutput`, declares no `emits`; `restore` alone declares `trashed: 'admits'` | the check, then the kernel move (`ctx.archive` and its siblings), which emits it — see [archive and trash](./archive-and-trash.md) |
| `trashed` | served as `GET`, `paged.over` an entity that declares `trash`, output is its `fields`, `narrows` checking exactly its trash key and no leading check, inputs as a `list`'s filters | `ctx.pageTrashed`, which checks the trash key on every row |

A `create` fills each column from one place: the primary key is a minted ULID; a check narrowed
to a **parent** fills the link column `<parent>_id` from its id, answers `not_found` if that
parent does not exist, and links the new row to it so the parent's grants reach it; an input
field fills the column of its snake_case name, same type; a column the entity declares in
`stamps` is the time or the caller; and a nullable column nothing names is left out of the
insert, to the column's default (`NULL` unless the table sets one). An optional input the caller
leaves out is written as `NULL`. A column
filled by none of these makes the operation a command with its own body, not a create.

A natural `key` makes the create idempotent, and under a parent the key must include the link
column `<parent>_id`: the check passed on the parent the caller named, and a key without the
link would let the replay answer another parent's row. The replay answers on the write key
alone, deliberately, as a hand-written idempotent create does. A caller who may create the row
is answered with the row already holding its key, whether or not they may read it otherwise.

An entity that declares `trash` or `archive` cannot pair a natural key with a derived create.
The replay would answer a row the kernel hides: a binned row to a caller who may not see the bin,
or an archived row the active view leaves out. Leaving hidden rows out of the lookup only moves
the clash to the insert. Whether re-creating such a row restores it, unarchives it or refuses is
your decision, so that create is written by hand. Without a key it derives as usual.

```ts
savedReplyFolder: {
  table: 'acme_folders',
  fields: z.object({
    id: z.string(),
    name: z.string(),
    created_by: z.string(),
    created_at: z.string(),
    updated_by: z.string(),
    updated_at: z.string(),
  }),
  key: ['name'],
  // What the platform fills from the call: the time, and the caller. No migration — the
  // columns are fields.
  stamps: {
    created_by: 'createdBy',
    created_at: 'createdAt',
    updated_by: 'updatedBy',
    updated_at: 'updatedAt',
  },
},
```

`stamps` names four kinds, each at most one string column that is not the primary key:

| Kind | Holds | Written |
|---|---|---|
| `createdAt` | `ctx.now()` | on insert |
| `createdBy` | the calling principal | on insert |
| `updatedAt` | `ctx.now()` | on insert, and whenever the row is written and emitted about |
| `updatedBy` | the calling principal | on insert, and whenever the row is written and emitted about |

A derived `create` writes all of them and a derived `update` writes the updated pair. No derived
body field may write a stamped column.

The declaration lands in `model.json`, so the host holds it, not only the derived handlers. The
host reads what a call **emitted**, not what it wrote. After an operation, a consumer or an
imported-event handler runs, and inside its transaction, every row it named in a `ctx.emit`, if
that row's entity declares the pair, must hold the call's `ctx.now()` and principal. If not, the
call fails `internal` and everything it wrote rolls back. A consumer's principal is its own, not
the principal of the caller whose event it reacts to.

That rule cuts both ways:

- **An emit about a stamped row counts as a write to it.** A handler that announces a row (a
  share, a link, an audit-style event) must stamp that row too, even if it changed nothing else in
  it.
- **A write with no emit about the row is not checked.** A handler that changes a stamped row and
  emits only about another entity, such as its parent, leaves the pair as it wrote it, and the host
  does not notice. The platform's rule that every mutation emits a fat event about what it changed
  is what closes that gap: emit about the row you wrote.

**An authored handler on such an entity that forgets to stamp a row it emits about fails**, which
is the point. Write the pair wherever you write the row:

```ts
ctx.sql.exec('UPDATE acme_folders SET name = ?, updated_at = ?, updated_by = ? WHERE id = ?', [
  input.name,
  ctx.now(),
  String(ctx.principal),
  input.id,
]);
ctx.emit({ type: 'acme.folder-renamed', /* … */ entity: { entityType: 'savedReplyFolder', entityId: input.id } });
```

Five things are not checked:

- **A write that emits about another entity.** See above: the host holds the rows a call names.
- **A row that is gone.** A delete has nothing left to stamp.
- **Kernel writes.** `ctx.archive`, `ctx.trash`, `ctx.restore`, a link, an attachment or a grant
  change only the platform's own state. They emit the kernel's own event types, and they leave the
  updated pair as it was.
- **An emit rolled back inside `ctx.atomic`.** It is gone with the write it described.
- **An entity that declares no updated stamp.** The host reads nothing for it. A scope with no
  such entity reads nothing at all.

An event names one id, so an entity with an updated stamp needs a single-column primary key.

A derived handler checks the declared key first, so a caller without it learns nothing about
whether the row exists; the bin is the exception, checked on every row by `ctx.pageTrashed`
instead. It reads and writes only the entity's declared columns, through `ctx.sql`, or for a
move through the kernel verb, which emits the move itself. An `enum` column is never a derived
write, because a change of state is a lifecycle edge with its own operation, and a row's first
state is its lifecycle's. A row with children is never a derived delete, because a cascade is
your decision. There are no hooks around a derived handler: an operation that needs one more
step than its shape is authored, and says why.

**Decided ([#2163](https://github.com/substrat-run/substrat/issues/2163)):** declared
`before`/`after` hooks remain deferred. The two parent-scoped
lists that motivated them now derive without a hook, and the remaining authored create and
list reasons in [#2162](https://github.com/substrat-run/substrat/pull/2162) did not describe
one extra step. Revisit the recorded hook design when an `authored` reason does describe
one extra step beside an otherwise correct derived body.

`operationsFor` leaves a derived operation out of the map it requires. Handing it a handler is
a compile error, and at load too if the map was cast.

When a shape is derivable and you write the handler anyway, say why with `authored`:

```ts
'acme/list-contacts': {
  summary: 'The contacts of one customer',
  authored: 'ranks the pinned contacts first, an order no declared sort expresses',
  …
},
```

The reason is the review artifact. It names what the derived handler would get wrong here.
`defineOperations` refuses, at module load:

- a derivable operation that declares neither `derive` nor `authored`, naming the shape;
- a `derive` whose declaration does not match its shape, naming the clause that fails;
- an `authored` with a blank reason, or on an operation nothing could derive;
- both together.

A release that learns a new derivable shape flags operations that passed before it — `create`
did. That is deliberate: each one gets the same choice, derive or say why not.

## The manifest, derived

```ts
export const manifest = moduleManifest.parse({
  …,
  permissions: permissionsUsedBy(operations).map(/* … */),
  events: { emits: eventsEmittedBy(operations), consumes: [] },
  ...manifestEntities(entities, {
    engines: [protocolEntities],
    attachmentTargets: [{ entityType: 'customer', readPermission: 'customer:read' }],
    relations: [{ entityType: 'protocol', parentType: 'customer' }],
    searchables: [{ entityType: 'customer', fields: ['name', 'number'] }],
  }),
});
```

`entityRelations` is **derived** from each entity's `parents` — local edges are never written
twice. `relations` is only for edges involving a composed published module's entity, and both sides are
checked against local ∪ published module names.

`searchables` is derived in the other direction: you name the entity and the fields, and the
helper carries the entity's **table and id column** across from the registry, because the
kernel cannot build an index without them and you should not have to say where a customer
lives twice. A field the entity does not have is a compile error, and so is a
composite-keyed entity — a search hit is one id, and a table keyed by `(customer, year,
month)` has none to return. See [Reads & scaling](/concepts/reads#finding-a-row-by-what-someone-typed).

## From entities to tables {#emit-tables}

An entity registry already describes a schema. Writing that schema again by hand as SQL is
a *second description* of the same rows — and second descriptions drift, invisibly, until a
query returns `undefined` for a column somebody renamed on one side.

[`@substrat-run/model-emit`](/reference/model-emit) derives the second from the first:

```ts
import { emitTables } from '@substrat-run/model-emit';
import { entities } from './spec/model.js';

const sql = emitTables(entities);
// CREATE TABLE acme_customers (
//   id         TEXT PRIMARY KEY NOT NULL,
//   number     TEXT NOT NULL,
//   name       TEXT NOT NULL,
//   created_at TEXT NOT NULL,
//   UNIQUE (number)
// );
```

Three things about it are worth knowing here, because they are consequences of how the model
is declared:

- **It is stricter than what you would have written.** The primary key becomes `TEXT PRIMARY
  KEY **NOT NULL**` — in SQLite a non-INTEGER primary key does not imply `NOT NULL`, so the
  hand-written version accepts a NULL id. Every hand-written `vertical_*` table in this repo
  had that hole; the emitter cannot produce it, and it refuses a nullable key column for the
  same reason. A composite `primaryKey` emits as a table-level `PRIMARY KEY (a, b)`, in
  declaration order — that order is also the index its columns are searched by.
- **It refuses rather than guesses.** A Zod shape it cannot map to a column throws, naming the
  field. `z.boolean()` is refused outright for a *row* (SQLite stores 0/1 — declare
  `z.number()` and keep the row type honest); it stays right for an operation's *input*. A
  column that genuinely holds a document is declared as `jsonColumn('a reason')`, and a bare
  `z.unknown()` remains an error, so deliberately-opaque and not-yet-modelled stay
  distinguishable.
- **It emits a schema, not a history.** `journalColumns`, `journalUniques` and
  `journalPrimaryKeys` replay an existing migration journal
  so a test can hold your registry and your journal to each other, and `planMigration` says
  what *one* new entry would have to contain — with a **derived** version number, because
  declaring a version is declaring a fact a diff already knows. It refuses anything that would
  rewrite history or lose data.

## `model.json`

`emitModel(entities)` renders the registry to deterministic JSON, checked in and re-emitted
by `pnpm lint:model --check` — the same shape as the permission and API checkpoints, so a
changed table or a moved parent edge appears in the pull-request diff.

It is the artifact for consumers that **must not execute your code** (a hosted console
drawing your model) or that want diffability rather than validators (a breaking-change
classifier).

A published module's `model.json` also opens with a top-level `version`: `emitModel(entities, { version })`
carries the published module's `manifest.version` verbatim, which versions the manifest **shape** rather
than the package and is bumped only when that shape changes. The checked-in artifact is the
field's reader, so a bump appears in the same diff as the change it announces. An app
passes no `version` and its artifact carries none.

Pass your operations as well, `emitModel(entities, { operations })`, and the artifact gains
`handlers`: each operation that declares `derive` or `authored`, with the shape or the reason.
A handler the platform takes over, or one you keep writing by hand, then shows up in the
diff with its reason.

It is **not** the input for a code generator. `z.toJSONSchema` keeps declarative constraints
and drops programmatic ones — a `.refine()` and a `.brand()` vanish without trace — so a
generator reading the JSON would emit validators weaker than you declared. A generator reads
the TypeScript, where the Zod objects are live.

## See also

- [`@substrat-run/model-emit`](/reference/model-emit) — the DDL emitter, the journal reader,
  and the migration planner in full
- [Modules & the manifest](/concepts/modules) — what a module registers
- [Permissions](/concepts/permissions) — keys, roles and the proof walk
- [Events & audit](/concepts/events) — fat payloads, `piiClass`, and the spine
