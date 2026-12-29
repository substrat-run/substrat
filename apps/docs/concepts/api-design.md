# What a good API looks like

Substrat is opinionated about API shape on purpose. Not because there is one true REST, but
because the alternative is that every app re-decides pagination, error bodies, time and
identifiers — and then a fleet of them disagrees, forever, in ways that only surface when
someone tries to write one client against two.

The goal of this page is a specific one: **a well-shaped API should be what falls out of the
defaults, not what a careful team remembers to do.** Where a convention is enforced
mechanically, that is said plainly. Where it is still a convention, that is said too.

::: info Status
Shipping today: the operation spine, boundary parsing, value types, the context clock,
lost-update safety, request idempotency, additive evolution, the generated OpenAPI
document, and the **error model** — every surface answers `application/problem+json`. The
**pagination** convention ships in `contracts` and is adopted across the platform's own
surfaces, but not yet by every published module and app. Nothing on this page is aspirational
without saying so.
:::

## The shape of one operation

Everything below is a variation on one idea, so it is worth seeing the whole thing once:

```ts
'callout/create-workorder': {
  summary: 'Open a work order against a facility',
  permission: 'facility:manage',
  input: z.object({
    facilityId: z.string(),
    description: z.string().min(1),
    priority: z.enum(['normal', 'urgent']).optional(),
  }),
  output: workOrder,
  http: { method: 'POST', path: '/workorders' },
}
```

That declaration is not documentation *about* the operation. It **is** the operation's
contract: the same Zod objects validate the request at runtime, type the handler at compile
time, and generate the OpenAPI document served at `/openapi.json`. There is no second place
where the truth is written down, so there is no second place for it to drift.

## The defaults

### 1. One operation, one permission, one event

Every operation's first line is its permission check:

```ts
assertAllowed(await ctx.check('facility:manage'));
```

Every mutation emits a **fat** event — one carrying enough payload that a consumer never
needs to read back across a module boundary to understand what happened. Together these give
you two things most systems retrofit badly: an authorization story that cannot be bypassed
by adding a route, and an audit trail that is a byproduct of doing the work rather than a
feature someone remembered.

How much of that is mechanism rather than discipline is worth being precise about, because
the honest answer is "most, not all":

- **Declaring the permission is a compile error to skip.** An operation carries either a
  `permission` or a `narrows` with a stated reason — never both, and never neither. An
  entity-narrowed check must say what it narrows to, in one of three forms: `entity` +
  `idFrom` (one type, id in a field), `entityFrom` + `idFrom` (the type comes from a field
  too, its admissible values read off that field's `z.enum`), or `refFrom` (a whole
  `EntityRef` the caller supplies — the published module case). Naming a field that does not exist
  does not compile, and neither does mixing the forms: `entity` beside `refFrom` is a type
  error, not a tie-break. See [Narrowed permissions](/concepts/model#narrowed-permissions).
- **The permission surface is re-emitted by CI.** `pnpm lint:permissions --check` renders
  each app's `PERMISSIONS.md` from the same objects the code uses, so a widened role
  cannot merge without appearing in the pull-request diff.
- **The handler's `assertAllowed` line is still a convention.** `tools/boundary-lint.mjs`
  enforces the data, network, spine-write and star-topology boundaries — it does not check
  that a handler calls its declared permission. That gap is closed by the declaration and by
  review, not by a linter.

### 2. Parse, don't trust

Input crosses the boundary through a Zod schema or it does not cross. Not "validate the
suspicious fields" — parse the whole input into a typed value, once, at the edge. Everything
downstream is then working with a value the type system already believes in.

### 3. Values that survive the wire

- **Money is a decimal string plus a currency**, never a float, and arithmetic goes through
  the shared helpers. See [Money](/concepts/money).
- **Identifiers are ULIDs.** Sortable by creation time, generated without coordination,
  and — usefully — they double as pagination cursors.
- **Instants are ISO 8601 with an offset**, stamped once and never re-derived.

The rule underneath all three: a value should mean the same thing after a JSON round trip as
it did before one. Floats and naive local timestamps both fail that test.

### 4. Lists are pages, not dumps

A list endpoint that returns everything is a bug with a delay on it. It passes review, it
passes tests, and then one tenant's table gets large.

The platform convention is **keyset pagination** — a cursor over the list's own sort key,
never an offset. The request carries the walk in the query string, and the response carries
it in **headers**, so the body stays the list it always was:

```http
GET /api/customers?limit=20&cursor=01J8Z3K7Q9WRT0P
```

```http
200 OK
Link: <https://api…/customers?limit=20&cursor=01J9A2M4X8QER1S>; rel="next"
X-Total-Count: 340

[ … ]
```

The `Link` is [RFC 8288](https://www.rfc-editor.org/rfc/rfc8288), the same header GitHub
serves, and it hands the client a URL to **follow** rather than one to assemble — so the
filters, the sort, the order and the page size travel with it and cannot be dropped by
accident. The cursor inside it is **opaque**: hand it back, never build or parse one. A
cursor replayed in a walk that did not mint it is refused with a `400` whose problem carries
`reason: "cursor_restart"` — the answer is to read the first page again. The `Link`'s
absence is how the walk ends: no `rel="next"`, no further request. `X-Total-Count` appears only for a
list that asked for a total.

**Why headers and not a `{ entries, nextCursor }` body.** Because the body is a published
contract and the walk is not. Wrapping the body renames a live endpoint's response — `[…]`
becomes `{ "entries": […] }` — so adopting paging broke every consumer an app could not
see, and the rational move was to leave an unbounded list unbounded, which is the opposite
of the point. It also could not be done at all for a list whose published shape was a bare
array: a body cannot be an array and an object at once. In headers, adopting paging changes
nothing a client was already reading.

A caveat that follows from the choice: a browser client on a **different origin** cannot
read `Link` or `X-Total-Count` unless the server lists them in
`Access-Control-Expose-Headers` — and the symptom is not an error, it is a list that looks
like it has exactly one page. `PAGE_EXPOSED_HEADERS` in `@substrat-run/contracts` is the
list to expose.

**Inside the platform, a page is still a value.** `ctx`-side and `stub.invoke` callers get
`Page<T>` — `{ entries, nextCursor }` — because an operation is transport-agnostic and a
test, a seed or another operation has no HTTP response to read a header off. The handler
returns `pageOf(...)`; the HTTP mount projects it. That is also why the platform's own
control-plane API still answers with the envelope in the body: its only consumers are the
console and dashboard, versioned and deployed with it, so it has no migration problem to
solve and no unknown client to protect.

There is **one** way to page, not two. Page numbers and `offset` are not offered, and that
is a decision rather than an omission: on live data rows shift between requests, so an
offset window silently skips and duplicates rows. A cursor names a *position in the
ordering* instead of a count of rows that have scrolled past, so a row inserted mid-walk
cannot push another onto a page you already read.

The cost is honest and worth stating: keyset gives you *next*, not *jump to page 7*. A page
number is not recoverable from a cursor, and asking for one is usually a sign the screen
wants a report rather than a list.

**A total count is available, and is opt-in.** Keyset cannot produce one for free — that is
the trade for correctness under concurrent writes — so a total is a second query per
request. Business software asks for it constantly (a table of work orders with no `1–20 of
340` reads as broken), so the platform supports it rather than pretending nobody needs it.
It just declines to charge every list for it. The second query counts every row the filter matches,
on every page and every refresh, so it costs more as the list grows while the page itself does not.
Ask for it where a screen shows the number, and not in a read that runs in a loop, on a schedule, or
is [kept current](/reference/app-client) while a page is open:

```ts
paged: { sortKey: 'id', total: true },
```

The handler then returns `countedPageOf(...)` instead of `pageOf(...)`, and the compiler
holds it to that; the total reaches the client as `X-Total-Count`. Two things to know about the number: it counts the **filtered** set — the
same `WHERE` the page ran under, never the table, which is the mistake that looks right
until a second list exists — and it is a snapshot, so rows written mid-walk can make page
one's total disagree with the rows eventually seen. That is inherent to counting a moving
set, not something to design around.

Two defaults worth knowing: HTTP list reads **default to a page** (20, capped at 200),
because egress is where an ever-growing table has to stop being a dump. Kernel-side reads
default to **unbounded**, because internal callers — provisioning, catalogs, sweeps — mean
"everything", and a silent cap there would let them mistake a page for the whole set.

**A search is not a list, and does not go on the list endpoint.** Once a list is paged, a
client filtering the page it received is searching the first page only — so a picker over a
large table needs a real index, not a `q` parameter bolted onto the list. Give it its own
route:

```http
GET /api/customers/search?q=ander&limit=10
```

The two reads have genuinely different contracts. A list is ordered by a declared sort key
and paged by a cursor over it; a search is ordered by *relevance*, which has no stable sort
key and therefore no honest cursor — paging a ranked result set reorders rows, and rows go
missing or double. So a search is **capped** and says so, and the caller narrows the term
rather than paging. One endpoint cannot carry both contracts, which is why every API that
has tried ends up with two anyway.

`/customers/search` does not collide with `/customers/{id}`: a static segment is registered
ahead of its parameter sibling, the same rule OpenAPI uses to resolve a concrete path before
a templated one. Declaring the operation is what gets you that ordering — a hand-written
route table has to do it by hand.

How the index itself is declared and read is in
[Reads & scaling](/concepts/reads#finding-a-row-by-what-someone-typed).

#### Declaring it

An operation declares `paged` and its `output` carries the **entry** shape; the platform
supplies the envelope, the query parameters and the handler's return type:

```ts
'acme/list-customers': {
  output: entities.customer.fields,   // the ENTRY, not an array
  paged: { sortKey: 'id', order: 'desc' },
  http: { method: 'GET', path: '/customers' },
},
```

`sortKey` is compile-checked against that entry's fields, and the handler is typed to return
`Page<Entry>` — so declaring `paged` and returning a bare array does not compile. See
[The model](/concepts/model#paged-reads) for the handler side.

::: tip Not adopted — enforced
An operation that declares no `paged` and answers with an array is **refused when the module
loads**. The gate looks through `.optional()`, `.nullable()`, `.default()`, `.readonly()`,
`z.promise()`, a union or intersection, the elements of a fixed tuple, `z.lazy()` and a pipe's out
side, and it refuses an output it cannot read (`z.custom()`, `z.any()`, `z.unknown()`, a
transform) or an unbounded container (`z.record()`, `z.map()`, `z.set()`, a tuple with a rest
element, an object with a `catchall`). What it does not judge is the inside of an object: `{ items: z.array(…) }`
is accepted, because the operation controls that shape, so a handler can still return a whole table
there. Routes declared with `defineRoutes` (the dashboard's) are not `defineOperations` and do not
go through it. The declared filter/sort vocabulary (`paged.over` — the kernel-composed half) is what keeps a
cursor correct under a caller-chosen sort, and the published modules and demos declare it; the
control plane, dashboard and console use the same convention on their own reads.
:::

::: tip The one place offset survives
The console's **scope-table browser** pages with `limit`/`offset`, deliberately. It is
random access into a table for a human reading rows — "jump to 5,000" is the actual
requirement, and drift between requests is not a correctness problem there. It is a
debugging surface, not a product API, and it is the exception that has to justify itself.
:::

### 5. Failures are data

An error is part of your API surface, not an accident that happens to it. `500 Something
went wrong` is unactionable for a human and worse for an agent; `validation_failed on field
'email'` can be recovered from without a person reading a log.

The shape is [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) `problem+json` with a
closed code taxonomy:

```json
{
  "type":   "https://substrat.net/errors/permission-denied",
  "title":  "Permission denied",
  "status": 403,
  "detail": "permission denied: customer:manage",
  "code":   "permission_denied",
  "permission": "customer:manage"
}
```

The codes are a small closed set — `unauthenticated`, `permission_denied`, `forbidden`,
`not_found`, `conflict`, `validation_failed`, `precondition_failed`, `rate_limited`,
`unavailable`, `internal` — because an open set is a suggestion. A module narrows one with a
`reason` slug it owns rather than inventing a code, which is the same boundary discipline
published modules follow everywhere else. Each code has a page under [Error codes](/errors/) saying
what it means, when it is returned and what the caller should do, and that page's address
is the `type` the document carries.

One rule that is not a detail: **`internal` never carries a message.** An unrecognised throw
is by definition one nobody reviewed for what it discloses, and a multi-tenant surface is
the wrong place to find out.

**A body with no `code` is telling you something.** When a transport is relaying a status it
did not raise — a throw nobody typed, a downstream app's own refusal — the body is
RFC 9457's `about:blank` form: the status, the message, and no taxonomy entry. Inventing a
code there would put our vocabulary on a failure we cannot describe, and a client switching
on `code` would match it. So the absence is the honest answer, and it is also the signal
that a throw site is still untyped.

You get all of this by throwing `substratError('conflict', 'the cart is empty', { reason:
'cart_empty' })` and letting `problemResponse` render it. `code` is the platform's, `reason`
is yours.

**Every failure names its request.** A request the platform stamped answers with an
`x-substrat-request-id` header, on every response it gets, and a problem body rendered for it
carries the same value as `requestId`. It is the id the dashboard's request view opens, so a
person who saw only an error can quote the request that explains it. It is opaque: a ULID,
nothing about the tenant or the scope. Module code reads it as `ctx.requestId`, a route as
`requestIdOf(c)`, for its own errors and log lines. A browser on another origin cannot read
the header unless the response exposes it: an app that answers its own CORS lists
`REQUEST_ID_EXPOSED_HEADERS` beside the paging and concurrency ones, and the public surface
exposes it already. A failure needs none of that, since its body carries the id. The control
plane's `/api` answers carry both too, under an id it mints per request. It names the request to
the control plane, not to an app, so an app's request view will not find it. A failure the
control plane recorded (a 5xx, or a withheld failure's `reference`) is filed under that same id,
and a refusal it decided records nothing. `substrat push`, `promote`, `preview` and the
CLI's control-plane reads print it as a final `request id:` line when they fail (`substrat
hostnames` still prints the bare error), and the client's `ControlPlaneError` carries it as
`requestId`.

::: warning A status read from the sentence is deprecated
A throw that declares nothing still gets a status from its wording, for now: "permission
denied" answers 403, "not found" or "unknown scope" 404, "invalid transition" or "immutable"
409. A later release stops reading the sentence, and such a throw becomes the caller's 400
like any other unrecognised one. Until then the app's own logs carry a
`vertical-host.untyped-refusal` line naming the code that keeps the status. Each worker
isolate logs a given code and first 120 characters of the sentence once, cuts a longer
sentence to those 120 (marked `… (truncated)`), and goes silent after 100 such lines; the
status is the same either way. This answers the same 404 with the same `detail`, and gains its `code`:

```ts
throw substratError('not_found', `customer not found: ${id}`);
```
:::

::: info The deprecated duplicate
Every body also carries `error`, a copy of `detail`, because every SPA in this repo read
`{ error }` before the model landed. It exists for one migration window and then goes —
read `detail`.
:::

### 6. Time comes from the context

An operation should not read the wall clock. It should ask its context what time it is, so
that tests can freeze it and replay means something:

```ts
const now = ctx.now();
```

This looks like a nicety until you try to test anything with a window in it — leave
balances, metering periods, booking availability — and find that the only way to assert the
interesting case is to wait for it. A host takes a `clock`, so a scenario hands in
`frozenClock` or `manualClock` and asserts the elapsed case exactly, instead of sleeping.

It is a mechanism rather than a convention: `new Date()` and `Date.now()` in module code are
`boundary-lint` **R6** violations, the same class of ban as a `node:*` import. Code that must
read the real wall clock — a JWT whose `exp` a remote server judges — opts out in a
reviewable `boundary-lint-allow R6` block.

The value is also stable for the whole invocation, which is a second thing worth having: the
rows a write leaves and the events announcing them agree about when they happened.

### 7. Writes are safe to retry

A client that times out does not know whether the work happened. It retries, and there is a
second work order. Agents make this acute rather than novel: they retry more aggressively
than people, and they do it faster.

The client sends a token it chose. The same token on the retry returns the first response
instead of doing the work again:

```http
POST /api/workorders
Idempotency-Key: dispatch-4471
```

```http
200 OK
Idempotency-Replayed: true

{ "id": "01J8Z…", … }
```

**Nothing is declared, and that is the difference from §7b.** Every operation on an unsafe
method honours the header, because a retried write creating a second entity is a hazard on
all of them — where a lost update is a hazard on the field-bag shape alone, which is why
`concurrency` is opt-in and this is not. The client opts in by sending a key; the server
never requires one. A `GET` is already idempotent, so the header is not honoured there:
doing so would mean serving a recorded *body* for a read, which is a cache with none of a
cache's rules.

**The recording is written inside the operation's own transaction**, and three properties
fall out of that one placement rather than from mechanisms of their own:

- **A failed request is retried, not replayed.** The operation threw, the transaction rolled
  back, and the recording went with it. There is nothing to find, so the retry executes —
  correctly, because nothing happened the first time. Recording failures would have meant
  deciding which of them are permanent, and a retry after a 500 is the most ordinary thing a
  client does.
- **A replayed response describes work that actually committed.** There is no window in
  which the recording exists and the rows it describes do not.
- **A concurrent retry cannot slip past.** Invocations serialise per scope, so the second
  request takes its turn after the first has committed. Every other implementation of this
  needs an in-flight state and a "still processing" 409; this one does not.

**A key names one request.** Send the same key with a different body and it is refused with
`409 conflict`, never served the earlier response — a client that received an answer to a
question it did not ask will act on it. Two deliberate identical writes are two writes, and
a client that wanted one sends one key. A key is also scoped to the caller who sent it: two
clients will both choose `1`, and a lookup that crossed that boundary would replay one
principal's response to another.

Two limits, stated rather than discovered:

- **A replay is not a fresh authorization.** The recorded response is returned without
  running the handler, and the permission check lives inside the handler. What bounds it is
  that a caller can only ever reach responses it received itself, and that a key is
  remembered for **24 hours**. The alternative — re-running the operation so the permission
  can be re-checked — is the duplicate execution the key exists to prevent.
- **A response too large to record (over 128 KiB) refuses its replay** with `409` rather
  than executing again. Fail closed: an error the caller can act on beats doing the work
  twice, and the original did complete.

**Opting out is a line someone wrote.** An operation whose response must not be recorded —
a freshly minted secret, a one-time token — says so, and the platform then refuses the
header rather than silently storing the response or silently executing twice:

```ts
'acme/mint-token': {
  idempotency: false,   // the response is a credential; do not record it
  …
}
```

Opt-out rather than opt-in because the two read differently in a diff: a missing opt-in is
invisible, while `idempotency: false` is something a reviewer can ask about. It is the same
reasoning `narrows` applies to a permission that is deliberately not node-level — state the
exception, never the rule.

::: tip Not the event spine's idempotency
Consumers have been required-idempotent since the beginning, and the contract suite checks
it: a consumer may see an event more than once and must settle to the same state. That is
the spine re-delivering. This is a client re-sending. Different boundary, different actor,
no relationship beyond the word.
:::

### 7b. A read-modify-write says what it is writing over

Two people open the same record, both save, and the second write silently destroys the
first. There is no error, no log line, and nobody notices until the data is gone. This is
the oldest bug in multi-user software and the one hardest to see afterwards — the row looks
fine, it is just wrong.

An operation that is read-modify-write declares `concurrency`:

```ts
'callout/update-facility': {
  permission: { key: 'facility:manage', entity: 'facility', idFrom: 'facilityId' },
  input: z.object({
    facilityId: z.string(),
    name: z.string().optional(),
    address: z.string().optional(),
    accessNote: z.string().optional(),
  }),
  concurrency: { over: 'facility', idFrom: 'facilityId' },
  emits: { entity: 'facility', entityIdFrom: 'id', type: 'callout.facility-updated', … },
  http: { method: 'PATCH', path: '/facilities/{facilityId}' },
}
```

Declared once, it does three things. Every response carries the entity's version as an
`ETag`. An unsafe method compares the caller's `If-Match` against that version **inside the
operation's transaction** and refuses a stale one with `412 precondition_failed`. And the
generated browser client remembers the tag from a read and sends it on the next write to
the same entity, so an app writes no header code.

**Opt-in, not blanket.** Most declared operations are command-shaped — `todo/rename-list`
takes a name, not a whole entity it read and echoed back — and two concurrent renames do
not lose an update. A mandatory precondition there is a forced round-trip guarding nothing.

**But not left to memory.** The shape that *does* lose updates is visible in the model: one
required field naming the row, every other field optional over that entity's own columns.
An operation of that shape with no `concurrency` is refused at module load, the same way a
bare-array list output with no `paged` is.

::: tip Why the guarded operation must emit
An entity's version is the ULID of the last event about it — there is no version column
([#901](https://github.com/substrat-run/substrat/issues/901)). So a guarded write that
announces nothing is *worse* than an unguarded one: both writers pass their `If-Match`,
neither moves the version, both commit, and both get a 200 with an `ETag` asserting the
write was serialised. `concurrency.over` is therefore compile-checked against the
operation's declared `emits`.

Adopting this in the Callout demo (since removed) is what revealed that `create-facility` had never emitted at all —
so every facility it created had no version, and no conditional update against one could
ever have succeeded.
:::

**A state move keeps the version** ([#2191](https://github.com/substrat-run/substrat/issues/2191)).
Archive, unarchive, trash and restore are the one kind of event that does not move it: they
change no field anyone read. So a tag held from before a move still matches after it, and the
move operations hand back no `ETag` because there is no new one to hand back. A trashed row
is refused (`404`) to every operation whose declared check names it except one that declares
`trashed: 'admits'` or `'purges'` — a restore, a delete for good, the purge — and a guarded one
of those still compares its `If-Match`. An **archived** row is refused to none: an edit sent
with a tag read before someone archived the row is admitted, lands on the archived row, and the
row stays archived.

Two smaller rules follow from the same reasoning:

- **The 412 does not carry the current version.** Handing it back turns the obvious client
  fix into a blind retry that overwrites whatever caused the refusal. Re-reading is what
  gives a user something to merge.
- **`ETag` must be in `Access-Control-Expose-Headers`** for a cross-origin browser client —
  `CONCURRENCY_EXPOSED_HEADERS` names it. Unexposed, the tag reads as `null`, no `If-Match`
  is ever sent, and the protection switches itself off silently in exactly the deployment
  shape where two editors are most likely.

### 7c. Too many requests is a 429 you can back off by

Every request to a hosted app is counted before it reaches the app, against two
budgets:

- **per credential**: a bearer token, else the browser's session cookie, else the client
  address. 1200 requests a minute by default.
- **per client address**: 6000 a minute by default, so that one caller rotating made-up
  tokens is still one caller.

Both budgets belong to one app install. Another tenant's traffic, or your own traffic to a
different install, never draws on them. The defaults are set so a normal client never meets
them; they exist for the frontend with a polling loop that never stops.

Over a budget, the answer is a `429` problem with `code: "rate_limited"`. It carries:

- `Retry-After`: the seconds to wait. This is the one header a client must obey.
- `RateLimit`: which budget refused.
- `RateLimit-Policy`: every budget the request was counted against. Successful responses
  carry it too.

```http
HTTP/1.1 429 Too Many Requests
Content-Type: application/problem+json
Retry-After: 60
RateLimit: "credential";r=0;t=60
RateLimit-Policy: "credential";q=1200;w=60, "ip";q=6000;w=60

{ "type": "https://substrat.net/errors/rate-limited", "status": 429,
  "code": "rate_limited", "retryAfter": 60, "detail": "Too many requests for this credential: …" }
```

A refusal is answered before your app runs, so your own CORS policy never sees it. It
carries its own instead: it reflects the requesting origin, allows credentials, and exposes
the three headers above, so a cross-origin page reads the 429 and its delay rather than a
network error. That policy applies to the refusal only, whose body is the caller's own rate
state; every other response keeps your app's CORS. A preflight (`OPTIONS`) is never
counted, so it always reaches your app's preflight handler. The client address is counted
first, and a request it refuses is not counted against the credential.

Which budgets count a request is decided by the surface its hostname is bound to, as the
platform resolved it; nothing the request sends can change it. The platform can put a surface
under a **public delivery** policy, for high-volume anonymous traffic such as media files or
public feeds, where many listeners share one carrier address. There, a caller with no bearer and
no session cookie is counted only by its client address, against a much larger budget of its
own, and a caller presenting a credential is still counted per credential as well. The address
budget is never removed. Every surface is on the default policy unless the platform says
otherwise, and choosing the policy is not yet something an app or a tenant declares.

A self-hosted app with no router in front mounts the same check itself:
`app.use('*', rateLimit({ nodeOf, clientIp }))` from `@substrat-run/vertical-host`, first on
the app. It counts in memory, so the budget holds for one process, and it holds at most
50 000 counters (`maxKeys`), forgetting the oldest first.

### 8. Surfaces only grow

Once shipped, an operation's surface evolves **additively**:

- new inputs are optional, with behavior-preserving defaults;
- emitted event payload fields are frozen — renaming, removing or retyping one means a
  `schemaVersion` bump, which today is a **replace**: consumer dispatch keys on the event
  type alone, so a dual-emit deprecation window is not available. See
  [the invoicing module's `underlag-exported` v2 note](/engines/invoicing/events#versioning);
- permission keys are never renamed.

This is the rule that makes a fleet of independently-deployed apps survivable. It is
also the rule that makes *deciding conventions early* matter so much: an additive-only
system is one where the cost of a wrong default compounds.

### 9. The document is generated, and CI diffs it

Every app serves `/api/openapi.json` and a rendered reference at `/api/docs`, both built
from the operation catalog — the same Zod schemas the handlers parse. The same reference
offers the app's event contract beside it (`/api/asyncapi.json`, AsyncAPI 3), built from
the events its modules declare. The emitted document
is checked in, and CI re-emits it to fail on drift.

The reason to care: a hand-written spec is a description of what someone believed the API
did on the day they wrote it. A generated one cannot be wrong without the code being wrong.

## What "well-architected" means here

Underneath the specifics there is one idea, and it is the same one the
[three-layer rule](/concepts/modules) expresses: **prefer mechanisms to conventions.**

A convention is a thing a careful person remembers. A mechanism is a thing a careless person
cannot get wrong. Substrat's bet is that most of what people call architecture discipline is
actually the absence of mechanism — so the platform spends its complexity budget on
compile-time joins, boundary lints, checked-in artifacts that CI re-emits, and contract
tests every adapter must pass, rather than on documents describing how to behave.

Two things follow that are worth stating, because they cut against instinct:

- **A good default is one you cannot silently opt out of.** Pagination that is available is
  pagination that half the endpoints skip.
- **Two human checkpoints stay human on purpose** — a migration diff and a permission diff.
  CI going red is what makes the reading unskippable; it is not itself the approval. Some
  judgments should not be automated away, and knowing which ones is part of the design.

## The defaults at a glance

| Default | Shape | Status |
|---|---|---|
| Permission declared | `permission` or `narrows` + reason | Compile error to omit |
| Permission checked first | `assertAllowed(await ctx.check(…))` | Convention + review |
| Fat events on mutation | payload complete for consumers | Convention + review |
| Boundary parsing | Zod at the edge | Shipped |
| Money | decimal string + currency | Shipped |
| Identifiers | ULID | Shipped |
| Pagination | keyset cursor, declared with `paged`; entries in the body, the walk in `Link` / `X-Total-Count` | Shipped; a bare-array list output with no `paged` is refused at module load |
| Lost-update safety | `concurrency` + `If-Match` / `ETag`, 412 on a stale tag | Shipped; compile error to omit on a field-bag update |
| Errors | RFC 9457 problem+json, closed codes | Shipped; `about:blank` where a status is all we have |
| Clock | `ctx.now()` | Shipped; `new Date()` in module code is a lint error |
| Idempotent writes | `Idempotency-Key`, response replayed for 24h | Shipped; honoured on every write, `idempotency: false` to opt out |
| Rate limits | per credential and per client address, per install; 429 + `Retry-After` | Shipped at the router; `rateLimit()` for a self-hosted node host |
| Evolution | additive only | Convention + review |
| API document | generated, CI-diffed | Shipped |
