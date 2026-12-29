# @substrat-run/vertical-host

The platform's `/internal/*` management contract — the routes the control plane calls to
provision, reconcile, introspect, snapshot, export/restore, bookmark/rewind and configure an
install — plus the `application/problem+json` error envelope, **authored once and mounted**
into an app's [Hono](https://hono.dev) worker. The `/model` export, `createModelHost`,
is how an app calls a language model on platform-held credentials, with no provider key
of its own; it has [its own section](#createmodelhost-options-—-from-substrat-run-vertical-host-model) below.

Before this package every sandbox-clean app hand-copied those routes and a Hono
`onError` into its own `worker.ts`. The copies drifted — route sets disagreed and some
workers shipped *without* the error handler, so a failing `/internal/restore` surfaced to the
control plane as the Workers runtime's bare `Internal Server Error` with no diagnosis. One
copy, mounted, removes that whole failure class.

## `mountPlatformSurface(app, deps)`

```ts
import { Hono } from 'hono';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { ROLES, OWNER_ROLE_KEY } from './provision.js';

const app = new Hono<{ Bindings: Env }>();

// your own user-facing surface:
app.get('/api/me', /* … */);
app.post('/api/invoke', /* … */);

// the entire platform contract + guaranteed error envelope, in one call:
mountPlatformSurface(app, {
  platformSecret: (env) => env.PLATFORM_SECRET,
  hostFor: (env) => hostFor(env),
  roles: ROLES,
  ownerRoleKey: OWNER_ROLE_KEY,
  onProvision,     // pending-owner claim / site registry (optional)
  resolveOwner,    // owner-of-record for reconcile (omit ⇒ 501)
  onConfigure,     // per-instance config store (omit ⇒ 501)
  ownerSeat,       // the owner seat's state, for the dashboard (omit ⇒ 501)
  mintOwnerClaim,  // a short-lived owner-claim link (omit ⇒ 501)
  transferOwner,   // hand the owner of record to another member (omit ⇒ 501)
  completeOwnerTransfer, // close that hand-over once seated and revoked (required with it)
  abandonOwnerTransfer,  // close an open hand-over without finishing it (omit ⇒ an abandon 501s)
  members,         // let the dashboard manage this app's members — vertical-auth's membersHook (omit ⇒ 501)
  onDeleteScope,   // (env, scopeId, tenantId?) — e.g. drop a scope from a registry (optional)
  staffReads,      // reads you serve to platform staff, by name (optional, see below)
});

export default app;
```

`onDeleteScope(env, scopeId, tenantId?)` receives the tenant ID from current control planes,
so an app can remove the scope from a tenant-specific registry. Older delete requests
omit the tenant ID; handle `undefined` if the hook must support them.

### Reads you serve to staff

An app can serve a read that only platform staff use, such as a report for support. Platform staff
reach it through the control plane, so they need no SQL console and no secret of yours. Declare each
read by name. A name uses lower-case letters, digits and hyphens.

```ts
mountPlatformSurface(app, {
  // …
  staffReads: {
    'agent-feedback': async ({ sql, query }) =>
      (await sql('SELECT id, kind, at FROM feedback WHERE at >= ? ORDER BY at', [query.since ?? ''])).rows,
  },
});
```

Staff call `GET /tenants/:tenantId/scopes/:scopeId/staff-reads/agent-feedback?since=…` on the
control plane. The control plane checks that the scope belongs to that tenant. It then asks your
deployment at `GET /internal/staff-read/agent-feedback`, with the tenant, the scope and the query
staff gave. Before your deployment is asked, the control plane writes an access-log row that names
the staff member. A second row records whether the read was answered or failed.

The control plane asks at that one route and no other. So staff can reach only the reads you
declare here. They cannot reach the platform's own `/internal/*` routes or your other routes.

A read gets no `env` and no host. It gets `sql`, the scope's read-only console, so it cannot write
through anything the platform hands it. `sql` runs one statement and refuses anything that writes,
changes the schema or changes the session. Like the console, it also refuses a statement that reads
what the console hides: the platform-request journal's `payload` and `result`, and a copy's working
tables. Put each value from `query` in the second argument, bound to a `?` placeholder (at most 100),
never into the statement itself. A read answers JSON of at most 1 MiB within 30 seconds. If an answer
contains the platform's credential, staff are not shown it. `GET /internal/staff-reads` lists the
names you declare.

### What it owns vs. what you supply

- **Generic routes** — `export`, `restore`, `bookmarks`, `migrations`, `rewind`, `snapshot`,
  `delete-scope`, `tables`, `tables/:table`, `query`, `history`, `facets`, `cause`,
  `effects`, `invocation`, `dead-letters`, `lifecycle-flow`, `operation-series`, `denials`, `denials/summary`, `capabilities`, `platform-requests`,
  `platform-requests/history`,
  `platform-requests/settle` — pure delegations to your scope host, owned entirely by the
  package. The table, query, denial and event reads (`tables`, `tables/:table`, `query`,
  `denials`, `denials/summary`, `capabilities`, `history`, `facets`, `cause`, `effects`, `invocation`, `dead-letters`, `lifecycle-flow`, `operation-series`) are how the
  control plane answers those questions for a *hosted* app, whose scope it cannot
  open itself: the transport delegates the read here, then records the K-24 access row
  for it as if it had served the read (see
  [`HostAdmin.recordDelegatedRead`](/reference/kernel)). `migrations` is delegated the
  same way but is schema metadata, and leaves no access row.
- **Connector write-back routes** — `connector-invoke`, `connector-attachment`,
  `connector-attachment-stream`, `connector-attachment-discard`, `connector-attachment/:attachmentId`,
  `connector-grant` —
  the far end of the shared control plane running this app's connectors (#574, #711):
  the connection directory and its sealed secrets live platform-side, so what comes *back*
  over these verbs carries no credential — an operation invoked as the connection, provider
  bytes in (multipart: a `meta` JSON field beside the `body` file; or, for a file too large
  to hold, `connector-attachment-stream`, whose body is the file itself, read into the
  bucket as it arrives, with the metadata and declared size in a header, #2498) or out (the
  raw bytes, with the record in a header; read from the bucket as the platform reads the
  response when your host has `connectorAttachmentOpenStreamLocal`, sent at the record's size,
  with the sha256 checked as the bytes pass so a mismatch breaks the body before its last chunk,
  #2514), and the `connection:<id>` grant tuple the first
  three are checked against. Both upload routes hold the metadata to
  `CONNECTOR_ATTACHMENT_META_MAX_BYTES` (8 KiB once URI-encoded) and answer one `400` for
  more. Both also hold the file to a size bound and answer one `413` for more, with a different
  bound for each because they hold the file differently: the stream route to
  `CONNECTOR_ATTACHMENT_STREAM_MAX_BYTES` (95 MiB, a request-size limit, since a stream is never
  held), judged from the declared size before it reads a byte; the multipart route to
  `CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES` (16 MiB, a memory limit, since a buffered file is
  resident several times over), judged from `Content-Length` before it buffers anything or, for a
  body without one, by cutting the read off at that size plus a 16 KiB multipart envelope (#2538);
  the multipart route's answer tells the caller to use a streamed upload. A
  streamed upload asks the connection's write gate before the first byte is read, so a
  connection that may not write stores no object (#2516). Its envelope binds the declared size and
  the metadata header, never the bytes, so the platform hashes the body as it sends it and, when
  the record the route answers names another sha256, removes the attachment through
  `connector-attachment-discard` (a host without `connectorAttachmentRemoveLocal` answers `501`,
  and the upload fails saying the attachment is still stored). The multipart route cannot: it buffers
  the body first, because the gate needs the parsed `meta`, so its bound is the only thing held
  before the bytes are read.
  Each is authorized in the scope's own DO like any other caller, and the grant has no
  revoke mirror because every delegated call re-passes the platform's live-connection
  gate first. Generic in the same sense as the group above: owned by the package,
  answered by your host's `connector…Local` members.
- **Members** — `GET /internal/members`, `POST /internal/members/invite`, `…/role` and
  `…/remove`: the dashboard's Members section for an installed app. One scope per call. The
  platform names the `caller`, the signed-in person, and every change is bounded by what that
  person holds **in this scope** (the kernel's assignment bound, asked in the same scope task
  that writes): an invite through `assignScopeRoleBounded`, a role move through
  `changeScopeRoleBounded`, which takes the old role and grants the new one together or not at
  all, and a removal through `revokeScopeRolesBounded`. A refusal answers `403` naming what is
  missing and writes nothing. Every bound is over the roles the person holds in the scope,
  never an invite row's recorded role. A removal takes every scope role first (a refusal
  writes nothing), then withdraws the open invite, then unbinds every login, so an accept of
  the old link afterwards finds nothing. The roster lists each open invite with both the role
  it was minted at and the roles its principal holds now. The owner of record answers `409`: move it with `owner-transfer`. So does a principal
  holding a role outside the hook's `roles`, such as a service account. A role move for someone
  whose invite is still open answers `409` too: withdraw it and invite them again at the new
  role, so an open invite's recorded role is always the role it confers. Omit `members` and all
  four answer `501` (this app declares no member roles), which the dashboard shows as such.
- **Flavored routes** — `provision`, `reconcile`, `configure`, `owner-seat`,
  `owner-claim`, `owner-transfer` — the package keeps the platform-secret gate, body parse and response
  envelope; you supply only the hook. Omit `resolveOwner` / `onConfigure` / `ownerSeat` /
  `mintOwnerClaim` / `transferOwner` and that route answers `501`. The two owner-seat routes are how the
  dashboard sees whether anyone has claimed an instance, and mints the claim link that
  binds its owner once the first-sign-in window has closed (see
  [vertical-auth](/reference/vertical-auth)). `owner-transfer` is the hand-over. Your
  `transferOwner` hook moves the owner of record; the package then seats `to` in
  `ownerRoleKey`, revokes `from`'s, and calls `completeOwnerTransfer`, in that order, so the
  scope always has a live owner seat. Sending the same hand-over again finishes one a failure
  left open, and once it is closed, answers `done` and changes nothing. Only the scope-level
  seat is revoked: `fromRevoked: false` can mean `from` still holds the role at the tenant
  level, which the platform, not the app, takes back. A reconcile's lockout
  repair re-seats whoever the record names, so after a hand-over it brings back the new owner,
  never the old one.
- **The gate** — one `/internal/*` middleware runs the platform-secret check; an unset
  secret fails closed (`403`).
- **The error envelope** — a Hono `onError` that maps the vocabulary of the kernel and its published modules onto HTTP
  (`permission denied → 403`, `not found / unknown scope → 404`, `invalid transition /
  immutable → 409`, a runtime fault → `502`) and renders every failure as an
  [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem document —
  `Content-Type: application/problem+json`, with the platform's closed `code` and, where a
  module narrowed it, the module's own `reason`. `error` is still present as a copy of
  `detail` for one migration window; read `detail`. Registered last, so mounting the surface
  installs it. The shape is the one every surface answers with, described in
  [API design § failures are data](/concepts/api-design#_5-failures-are-data).

## `problemResponse(c, err)`

The same envelope, for an app's **own** routes. The `onError` above is registered by
`mountPlatformSurface` for the whole app, so an app that mounts the platform surface
already answers problem+json everywhere; an app that owns its `onError` — to log, or to
map its own domain errors to a status first — keeps the shape in one line:

```ts
import { problemResponse } from '@substrat-run/vertical-host';

app.onError((err, c) => problemResponse(c, err));
```

An `HTTPException` that already carries its own response is handed back untouched, so a
redirect or a `WWW-Authenticate` a route chose survives. `demos/manyfold` is the worked
reference.

## `mountOperations(app, operations, resolveStub, options?)`

One route per declared operation, from the same object the module registers — the seam that
reads `If-Match` (a stale tag → `412 precondition_failed`) and `Idempotency-Key` (a reused
key → `409 conflict`, a replay → the stored response with `Idempotency-Replayed: true`) on
every unsafe method, so an app never hand-parses either header. It maps the kernel's own
vocabulary to a status (`PermissionDenied → 403`, a `ZodError` → `400`, a runtime fault →
`502`) and re-throws everything else unchanged, so an app's domain errors reach
`app.onError` exactly as before — this decides the status, `problemResponse` decides the
shape. A runtime fault is the runtime's own `retryable` or `overloaded` flag, or one of the
message shapes it is known to emit (`internal error; reference = …`, a Durable Object reset, a
"transient issue"). Those shapes count only for a throw that declared **no** code: a
`substratError('conflict', '… transient issue …')` answers `409`, not `502`, because a declared code
is the request's answer whatever its sentence says. To escalate to a platform fault, declare no
code. A throw that declared no code but whose sentence says "not found", "permission
denied" or "invalid transition" still gets 404, 403 or 409 for now; that reading is
deprecated and announced in the log
([API design](/concepts/api-design#_5-failures-are-data)), so declare the code instead.
Two declarations that would dispatch identically fail at mount, naming both. The
headers and their semantics are specified in API design —
[§7 writes are safe to retry](/concepts/api-design#_7-writes-are-safe-to-retry) and
[§7b a read-modify-write says what it is writing over](/concepts/api-design#_7b-a-read-modify-write-says-what-it-is-writing-over).

### It also serves the API reference

`mountOperations` registers `GET /api/docs` and its self-hosted renderer at
`/api/docs/renderer.js` automatically, and the OpenAPI document the page renders at
`GET /api/openapi.json`. The document is derived from the operations the call mounts, the
same catalog the routes and the MCP tools come from, and is read through `resolveStub`: a
signed-out visitor gets a 401, which the page turns into a sign-in prompt. The page reads it
with the browser's existing session; try-it calls stay on the app's origin. No CDN, asset
build step, or per-app docs route is needed, and because both paths sit under `/api`, a dev
server's Vite proxy and a hosted app's `runWorkerFirst: ['/api/*']` already reach them.

`docs: { info: { title, version } }` names the derived document, and
`docs: { document }` serves one the app already builds (with its own tags and prose)
instead.

`docs: { modules }` adds the app's event contract: the AsyncAPI 3 document of what those
modules send and receive, at `GET /api/asyncapi.json` behind the same door, built by the
kernel's `deliveryContractOf` (the function behind the checked-in `asyncapi.json`). The page
then offers one reference with a switch between **HTTP API** and **Events**: channels, send
and receive operations, and each message's payload schema. The generated entry passes the
modules its host registers, so an app on one needs nothing more. With no `modules`, or
modules that send and receive nothing (a 404 there), the page renders the HTTP reference
alone. A route registered at `/api/docs`, `/api/openapi.json` or `/api/asyncapi.json` before
`mountOperations` takes precedence; use `docs: false` to disable both when supplying your
own reference.
As with the other mounted routes, call `mountOperations` before an API catch-all.

### It also mounts the MCP surface

The same call renders those operations a second way: an
[MCP](https://modelcontextprotocol.io) endpoint at `${basePath}/mcp`, one tool per
operation that declares `http`, dispatching through the same `resolveStub` and the same
permission checks. On by default and zero rows of setup — `mcp: false` in the options
turns it off, and `mcp: { path, serverInfo, instructions }` configures it (`instructions` is the
handshake's guidance on using the tools together, text or a per-request function). Per
operation, `mcp: false` keeps a machine-facing route out of the tool list,
`mcp: { images: [...] }` answers the named output fields as
[MCP image content](/concepts/mcp#answering-with-a-picture), and
`mcp: { destructive, idempotent }` hints what a write does that its method cannot say.

`mcpToolsOf(operations)` is exported so an app can see or assert its own tool surface
without standing up a server. See [the MCP surface](/concepts/mcp).

### The scope host is structural

`hostFor` returns anything satisfying the `VerticalScopeHost` interface — the `…Local`
methods plus the introspection and platform-request reads. Every member is required, and
the list grows with the routes above: beside the lifecycle halves (`provisionScopeLocal`,
`restoreScopeLocal`, `projectRolesLocal`, `exportScopeLocal`, `snapshotScopeLocal`,
`deleteScopeLocal`, `migrationBookmarksLocal`, `rewindScopeLocal`) it now needs
`appliedMigrationsLocal` (#1320) and the six event reads — `entityHistoryLocal`,
`facetEventsLocal`, `eventCauseLocal`, `eventEffectsLocal`, `invocationEventsLocal`, `deadLettersLocal` — plus the introspection reads
(`introspectScopeTables`, `introspectScopeTable`, `introspectScopeQuery`, and `readTombstoneTable`, #2563), the denial reads
(`listDenialsLocal`, `summarizeDenialsLocal`), the platform-request reads and settle
(`listPlatformRequests`, `listPlatformRequestHistory`, `settlePlatformRequest`), and the
connector write-back's far end (`connectorInvokeLocal`, `connectorAttachmentUploadLocal`,
`connectorAttachmentOpenLocal`, `connectorGrantLocal`). A host written against an older
list fails to compile, which is the point of the interface being structural. The package therefore depends on neither
`@substrat-run/adapter-cloudflare` nor any concrete host, and a future adapter fits the
same shape.

### The table page, the console and the held flag (#2563)

`introspectScopeTable` and `introspectScopeQuery` refuse a scope the deployment does not hold
(`409`, the shared sentence). `readTombstoneTable` does not: the carry reads a wiped copy's
`_substrat_meta` tombstone through it, and only the carry and its cleanup call it. On the wire,
`GET /internal/tables/:table` runs the guarded read only when the query carries `held=1`
(strictly that value; `0`, `true`, an empty value or none read as `readTombstoneTable`, so a
control plane that predates the flag keeps working). `POST /internal/query` is guarded outright
and takes no flag. The default flips to guarded in a later release.

### Self-enforcing

An app that never calls `mountPlatformSurface` has no `/internal/provision`, so it fails
to provision on first deploy and in its scenario test — louder than any lint could be.

## `mountPublicSurface(app, options)`

A surface anybody's browser may call, from a page you never served — a support widget, an
embeddable booking form. The other two mounts both assume a caller: `mountPlatformSurface`
is gated by the platform secret, `mountOperations` resolves a stub from whatever the app
authenticated. A visitor in a chat bubble has neither, and never gets a principal.

```ts
import { mountPublicSurface } from '@substrat-run/vertical-host';

mountPublicSurface(app, {
  service: 'widget',          // the service principal this surface runs as, named by you
  basePath: '/widget',
  resolveActor: async (c, { origin, service }) => {
    const desk = await deskFor(c, origin);           // which install — from the request, never the body
    if (!desk) return null;                          // → 403, same answer as an unlisted page
    const stub = await stubFor(desk, service);
    const invoke = <T,>(op: string, input: unknown) => stub.invoke(op, input) as Promise<T>;
    const { origins } = await invoke<{ origins: string[] }>('desk/widget-origins', {});
    return { invoke, allowedOrigins: origins };      // read LIVE, per request
  },
  routes: (route) => {
    route.post('/sessions', async (c, { actor, origin }) =>
      c.json(await actor.invoke('desk/widget-start', { origin })),
    );
  },
});
```

Three properties, and they are the reason this is platform code rather than a snippet:

1. **It runs as a declared service principal, and only that.** No header, cookie or body
   field on a public request selects an actor — you name one service at mount, and every
   call is invoked as whatever `resolveActor` answers for it. A public surface that can be
   talked into a different principal is not public, it is unauthenticated privilege.
2. **CORS is answered in middleware, from an async resolver, per request.** Not
   `hono/cors`: its `origin` callback is synchronous, so an allowlist living in a scope has
   to be cached at boot — and the cached copy disagrees with the live one the moment an
   admin edits it. The **preflight** is the first place the live list has to be true, since
   a browser that cached a permissive one never sends the request.
3. **The refusal happens before the handler.** Withholding `access-control-allow-origin`
   stops a browser *reading* a response; it does nothing to stop the write behind it. So an
   unlisted origin never reaches a route, and a page holding a leaked session token cannot
   post from an origin the install never listed.

The `Origin` **header** is what is checked — a browser sets it and a page cannot forge it —
never a body field, which would be a suggestion. Refusals are *thrown*, so they go through
the same `onError` every other refusal on the worker does. Paths are relative to `basePath`,
so a route cannot be declared outside the middleware guarding it, and the preflight
advertises exactly the methods the surface registered. `demos/ticket0` is the worked
reference. Rate limiting is not here yet.

## `mountLiveReads(app, options)`

The route a page holds open to hear that something changed: `GET /api/live`, a WebSocket
subscription to the scope's change feed. A frame names the entity that changed, and the page
re-reads it through the operation it already calls. Mount it on both hosts:

```ts
import { mountLiveReads } from '@substrat-run/vertical-host';

mountLiveReads(app, {
  live: (c) => hostFor(c.env).liveReads,             // undefined on the pure host
  subscriber: async (c) => {
    const node = nodeFor(c.req.raw, c.env);          // tenant + scope, as the router asserted them
    const principal = await principalFor(c.env, c.req.raw);  // your own session: the principal only
    return principal ? { ...node, principal } : null;
  },
});
```

Take the tenant and scope from where the rest of your routes take them, the node the router
asserted for this request, and only the principal from the session. Never take the scope
from the session or from anything the client sent: the socket would then subscribe to
whichever scope the cookie or the query string named.

Register it before `mountOperations`. It decides four things, in this order:

1. **It is a WebSocket handshake.** Anything without `Upgrade: websocket` is `426` with
   `x-substrat-live: not-an-upgrade`, before anything else is asked. This is what makes the
   next rule safe: a browser's WebSocket API always sends `Origin`, while a plain cross-site
   GET carrying a `SameSite=Lax` cookie may not.
2. **The page asking is your own.** A browser sends cookies on a WebSocket handshake, and a
   WebSocket handshake is not subject to CORS. A `SameSite=Lax` session cookie does not
   help either, because another tenant's subdomain of the platform's domain is the same site.
   So the route compares the `Origin` header with the request's own origin, exactly (scheme,
   host and port), and answers `403` on any difference, including `Origin: null`. The host is
   not asked and `subscriber` is not called. A WebSocket handshake with no `Origin` did not
   come from a browser page, and goes through.
   Behind a TLS-terminating proxy on a self-hosted node server, the request's URL is `http`
   while the page's `Origin` is `https`, so the route answers `403`. That costs only the
   push: a client that keeps its poll as the floor, as ticket0's does, goes on polling.
3. **This host can push at all.** The pure host has no `liveReads`, so the route answers
   `501` with `x-substrat-live: poll`. That is the same header the hosted adapter sets on its
   own refusals, so a client that reads it keeps polling whichever end said no. The name is
   exported from `@substrat-run/contracts` as `LIVE_MODE_HEADER`, with its values as `LiveRefusal`.
4. **Who is asking.** Your `subscriber` callback, from your own session. `null` is `401`,
   never a subscription as some default principal.

The route does not decide what a subscriber hears. The scope checks every frame against the
`liveTargets` read permission your module declares, on that frame's entity, so subscribing
grants nothing. `path` moves the route; the gate moves with it. `demos/ticket0` is the worked
reference.

### Narrowing a feed to one entity

`subscriber` may also return `within`, an `EntityRef`. The feed then carries only frames about
that entity and what hangs beneath it through declared parent edges (what `ctx.link` and
`ctx.relink` write), the same walk a permission check makes. The principal's own check still
runs on every frame, so `within` can only take frames away. A screen watching one record
passes it to stop hearing the rest of the scope.

Two built roots go further. Each replaces the per-frame check with a check on the **root**,
and each frame is then a bare nudge (`{ kind: 'nudge', id, at }`) that names no event type and
no entity, because the subscriber may not be able to read each row beneath it. Both come from
`@substrat-run/kernel`, and a plain object of the same shape is refused: the builder is the
only way in.

- **`within: checkedWithin(entity, permission)`**: for a signed-in principal whose grant
  reaches the root but not each row the way a `liveTargets` key would. The principal must
  pass `permission` on `entity` at the handshake, or the route answers `403` with
  `x-substrat-live: forbidden`. The check runs again, once per socket, on every pass that has
  a row beneath the root to announce. If it refuses or throws, the scope closes the socket
  (`1008`) before sending anything, and the client's reconnect meets the `403`. A withdrawn
  grant, or a root moved out of the grant's reach, therefore ends the feed. ticket0's portal
  does this (`harness/portal-live.ts`): rooted at a conversation's public thread, checked on
  the customer's own `conversation:read-own`.
- **`within: vouchedWithin(entity, { because })`**: for a subscriber with no principal of its
  own, such as a visitor holding a session token. Your code proves access once, before
  subscribing, and nothing re-checks it, so a token revoked while the socket is open keeps
  receiving nudges until the socket closes. That is accepted for ticket0's widget
  (`harness/widget-surface.ts`), rooted at the visitor's session, because the nudge names
  nothing and every re-read it causes is checked again.

Prefer `checkedWithin` whenever there is a grant to check: authority then leaves with the
grant. For either one, root the feed at an entity whose subtree holds only what the caller may
see, because the walk is the row filter.

### A socket ends with its session

`subscriber` may return `expiresAt`, the instant the caller's credential stops being valid.
`AuthSubject.expiresAt` from `@substrat-run/vertical-auth` carries it: a session cookie's or a
bearer's `exp`. A handshake at or past it is refused, and the scope closes the socket (`1008`)
on its first pass at or past it, before sending anything, whatever the caller's grants still
say. A scope nobody writes to has no passes, so the scope also sets an alarm for the earliest
expiry among its sockets and closes them then. Without `expiresAt`, a socket lives until one
end closes it.

### How many sockets

One principal may hold 8 live sockets on a scope (`LIVE_SOCKETS_PER_PRINCIPAL`, the hosted
adapter's own limit). The next is accepted and closed at once with `LIVE_CLOSE.tooMany`
(`4429`), because a browser never sees a failed handshake's status, only a close code. A client
should read `4429` as "poll and stop asking", not as a reason to reconnect. It can import
`LIVE_CLOSE` from `@substrat-run/contracts/wire-headers`, which imports nothing, so a browser
bundle takes the close codes without the rest of the package. `checkedWithin` gates are asked once per
(principal, key, root) per pass, however many of those sockets share a root, when the scope
reads its permissions from its own storage. A scope that still reads them from the directory
asks once per socket instead (see below).

### How fresh a live decision is

Each frame is decided just before it is sent. A decision the pass reuses for a later socket or
row (a `checkedWithin` gate, the walk up from a row) is reused only while all three of these
still hold, checked against the clock immediately before each send:

- nothing has been written to the scope since the decision was made;
- no grant, tuple, parent edge or entitlement in the scope has reached its `expires_at` since
  the decision was made;
- the scope reads its permissions from its own storage. While it still reads tenant tuples,
  roles and org membership from the directory, a change there writes nothing in the scope, so
  the gate is asked again for every socket and row.

What stays open is a change that lands while a check is still being evaluated. It can let that
one evaluation's frame through: one nudge, after the change. Frames carry no content (a nudge
names no entity, and a `change` frame only names a row the subscriber could read when it was
checked). The next frame, the next pass and the client's poll all see the change. This is the
live-read freshness contract: a push is a hint that can be up to one evaluation stale, and the
read it prompts is checked as usual.

## `connectRequestUrl(controlPlaneUrl, ids)`

How an app starts a provider consent round **itself**, for the case the
[connections hub](/connectors/) does not fit: the people connecting a new client company to its
bookkeeping provider work inside the app and have no dashboard account, and there is no
credential to paste until the round has happened.

The app asks by **writing**, and calls nothing. Its operation checks the permission and writes
the request with `requestConnect` from `@substrat-run/kernel`. Its worker then sends the browser to
the platform's own page for that request:

```ts
import { assertAllowed, requestConnect } from '@substrat-run/kernel';
import { connectRequestUrl } from '@substrat-run/vertical-host';

// module.ts — the authorizing act, and the only place a permission is checked
const connectClientBooks: OperationHandler<{ clientId: string }, { requestId: string }> = async (ctx, raw) => {
  assertAllowed(await ctx.check(PERM.manageIntegrations));
  // …
  const requestId = requestConnect(ctx, {
    provider: 'fortnox',
    subjectRef: client.id,                      // your name for what is being connected, echoed back
    returnUrl: `https://${host}/clients/${client.id}`,
  });
  return { requestId };
};

// worker.ts — the redirect, and nothing else
const { requestId } = await scope.invoke('crm/connect-client-books', { clientId });
return Response.redirect(connectRequestUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId }), 303);
```

The page reads the request out of the scope that wrote it, checks it, and sends the browser on to
the provider's consent screen. Consent, exchange and sealing happen on the platform, which owns the
callback. The app never holds the platform credential, the signed state, the consent code or
the token. The connection is stamped `createdBy` the principal of the operation that wrote the
request, as the kernel recorded it, so the audit trail leads back to that `ctx.check`.

What the platform decides, not the app:

- **Which app** the connection lands on, from the directory's record for the scope.
- **Where the browser returns.** `returnUrl` must be an https surface bound to this scope. A request
  whose `returnUrl` is not is refused, and the page shows its own message instead of redirecting.
- **How long the request lasts.** `ttlSeconds` (at most 900, the default) counts from the operation
  that wrote it. `requestConnect` refuses a longer value in the operation.
- **Once.** The first visit spends the request. A refresh, a second tab or a replay is refused.
- **Who may start one.** A person acting as themselves. A request written by a schedule, a consumer
  or an impersonated session starts no round.

When the round settles, the browser returns to `returnUrl` with the outcome, as before, and with
`subjectRef` echoed. A refusal at the page returns there with `?error=connect_unknown`,
`connect_expired`, `connect_refused`, `connect_unavailable` (nothing was spent; try again) or
`connect_interrupted` (the round may have been spent; press Connect again). A request nobody followed
expires, and the platform's next drain settles it, which frees its slot in the scope's pending requests.

`owner: 'scope'` asks for the scope's own connection (Fortnox, for a store that keeps its own
books), held to the same conditions as before: the provider's connector opens a scope's own
connection, and the scope's running version declares an `on-request` landing for it. The request
needs no other proof of the caller, since the platform read it out of the scope's own journal.

## `connectCredentialUrl(controlPlaneUrl, ids)`

How an app takes a pasted credential (an API key, a client id and secret) for a provider with no
consent round, **without ever holding it**. The app asks by writing, and the person types the key into
a form the platform owns.

::: info Off until the platform turns it on
The platform's form is behind a setting that is off by default. Until it is on, the form stores
nothing, and each request is refused with a `connection.credential-refused` event carrying status
`503`.
:::

```ts
import { assertAllowed, requestConnectCredential } from '@substrat-run/kernel';
import { connectCredentialUrl } from '@substrat-run/vertical-host';

// module.ts — the authorizing act, and the only place a permission is checked
const connectFiles: OperationHandler<Record<string, never>, { requestId: string }> = async (ctx) => {
  assertAllowed(await ctx.check(PERM.manageIntegrations));
  const requestId = requestConnectCredential(ctx, {
    provider: 'acme-files',
    fields: [{ key: 'apiKey', label: 'API key', secret: true }],
    returnUrl: `https://${host}/settings/integrations`,
  });
  return { requestId };
};

// worker.ts — the redirect, and nothing else
const { requestId } = await scope.invoke('crm/connect-files', {});
return Response.redirect(connectCredentialUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId }), 303);
```

The form reads the request out of the scope that wrote it and asks for the fields it names. For a
provider your app defines itself (`crm.acme`), leave `fields` out: the form asks for what the
connector's declaration names, and its grants are the declaration's too. When the person sends the
form, the platform asks the provider about the key first, as every door does. A key the provider
refuses is not stored. A provider that cannot be reached is a different answer: for a provider whose
connection is keyed on the account the check names, nothing is stored, and for any other the key is
stored unverified, as on every door, and the connection's own health shows it. The key is never in
your scope, its journal, its events, or a log line. For a provider your app defines, your own
connector's candidate check (`probeCandidate`) is handed the key to check it, as on every door: that
is the one place your code sees it.

Your app hears what happened as an event on the request:

- `connection.credential-stored`, with `connectionId` and `created` (false when it rotated a live
  connection's key);
- `connection.credential-refused`, with `code` and `status`: `422` when the provider refused the key,
  `410` when the request expired, `503` while the form is off.

What the platform decides, not the app:

- **Who may send it.** A person acting as themselves, in the browser that opened the form. A request
  written by a schedule, a consumer or an impersonated session gets no form, and a submission from
  another page or another browser stores nothing.
- **How long the request lasts.** `ttlSeconds` (at most 1800; 900 by default) counts from the
  operation that wrote it. The form can be reloaded until it is sent; a field left empty shows it
  again without spending the request.
- **Once.** A stored key or a refusal spends the request. Press Connect again for a new one.
- **Where the browser returns.** `returnUrl` must be an https surface bound to this scope, as for a
  consent round. The form does not send the browser back by itself: it shows the outcome, with a
  **Back to the app** link to `returnUrl`, carrying `subjectRef` for a stored key and `?error=` and the
  reason for a refusal (`connect_credential_refused` when the check of the key did not pass: the
  provider refused it, or the platform refused the request that asks).

`owner: 'scope'` stores the scope's own connection, held to the same conditions as a consent round's.

## Asking the platform from your worker

A few things your worker asks the platform for directly, while it serves a request: what became of
the [connect links](#listconnectlinks-request) you name, how your
[bindings](#listbindings-request) fare, a [poll now](#syncconnections-request), a hosted
[checkout](/connectors/stripe#opening-a-checkout) and your [mail address](#mailinaddress-request).

- **Check first, in your operation.** The worker's call makes no permission decision. Your operation
  does, and answers what the worker then asks for.
- **Call from the worker, never from inside a Durable Object.** The call carries no credential: the
  platform accepts the app the request was dispatched to. From a Durable Object nothing shows which
  app is asking, and the call is refused.
- **Every call takes `{ controlPlaneUrl: env.CONTROL_PLANE_URL, tenantId, scopeId }`** beside its own
  fields. Which app asks is read from the platform's record of the scope, never from the call.
- **A refusal throws**, with the platform's `status` and, where it named one, the taxonomy code as
  `problemCode` (branch on that, not on the sentence). An *unreachable* control plane is a different
  failure: the `fetch` itself rejects, with a `TypeError` that has no `status`.

Everything that **changes** something is asked for by writing instead, from your operation, and
answered by an event: see [`connectRequestUrl`](#connectrequesturl-controlplaneurl-ids),
[`connectCredentialUrl`](#connectcredentialurl-controlplaneurl-ids) and the sections below.

## `listConnectLinks(request)`

A **connect link** is a provider consent round you mail to somebody else. A bookkeeping bureau's staff
work in the app, but the person who must approve at Fortnox is the client company's own
administrator, who has no account anywhere and opens the link days later from an inbox. The platform
holds each link as a row, so it is **single-use** (the platform's callback spends it before storing the
credential), **revocable**, and lives seven days unless you ask for up to thirty.

The link's URL is a credential that must not be kept in your app's records, so the platform mints and
mails it for you, on a platform that has this switched on:

```ts
import { requestConnectLink } from '@substrat-run/kernel';

assertAllowed(await ctx.check(PERM.manageIntegrations));
const requestId = requestConnectLink(ctx, {
  provider: 'fortnox',
  to: client.fortnoxAdminEmail,             // who approves at the provider
  subject: `Connect ${client.name} to Fortnox`,
  message: `Your bookkeeper asks you to connect ${client.name}'s Fortnox account.`,
  subjectRef: client.id,                    // stored on the link, shown when you list it
  ttlSeconds: 14 * 24 * 60 * 60,            // optional: default 7 days, at most 30
});
```

The message is plain text; the platform appends the link and when it stops working, and sends from
its own address (`fromName` sets the display name). Your app needs the email-sender capability. The
platform answers with a `connect-link.sent` event carrying `linkId` and `expiresAt`, or
`connect-link.send-refused`. The person whose check passed is the link's `createdBy`.

**Keep the link id** on your own row, beside the `subjectRef` it was minted for. Reading and revoking a
link both name it by that id; there is no "every link this scope minted" read.

```ts
import { listConnectLinks, ConnectLinkRequestError } from '@substrat-run/vertical-host';

const { linkIds } = await scope.invoke<{ linkIds: string[] }>('crm/books-links', {});   // your ctx.check
const { links } = await listConnectLinks({ controlPlaneUrl: env.CONTROL_PLANE_URL, tenantId, scopeId, linkIds });
```

`listConnectLinks({ …, linkIds, provider?, outstanding? })` answers the named links (1 to
100 ids), newest first — each with its `status` (`outstanding`, `used`, `revoked`),
`expiresAt`, and once spent, `usedAt`, `accountRef` and `accountLabel` (for Fortnox: the
database number and the company name that consented). An id that is not one of this scope's
links is left out of the answer rather than refused. A refusal throws `ConnectLinkRequestError`.

**To withdraw a link**, call `requestConnectLinkRevoke(ctx, { linkId })` from `@substrat-run/kernel` in
your operation, after its own check. The platform answers with `connect-link.revoked`, whose
`linkStatus` is `used` for a link already spent (disconnect the connection instead), or with
`connect-link.revoke-refused`. The tenant's admin also sees your outstanding links on the dashboard's
integrations card and can revoke them there.

Where the round ends is yours to choose. **Leave `returnUrl` out for a link mailed to someone
with no account on your surface** — the round then ends on the platform's own page, whose copy
sends the reader back to whoever sent the link. With a `returnUrl` (https, on a hostname
bound to this scope), success and every refusal return there, plus `link=<id>`; a spent, withdrawn,
lapsed or unknown link arrives as `?error=link_used`, `link_revoked`, `link_expired` or `link_unknown`.
A link is refused for a preview or a fork, and for a provider with no platform consent round.

## `listBindings(request)`

A scope's **own** connection is bound to that scope with that scope's options (#2732) — one folder of a
file source per scope, say, where a tenant-wide landing would mirror the same folder into every scope.
The credential is stored through the platform's form
([`connectCredentialUrl`](#connectcredentialurl-controlplaneurl-ids)) or a consent round
([`connectRequestUrl`](#connectrequesturl-controlplaneurl-ids)), with `owner: 'scope'`. Binding it is
asked for by writing, in your operation, after its own check:

```ts
import { requestConnectionBind, requestConnectionRevoke, requestConnectionUnbind } from '@substrat-run/kernel';

assertAllowed(await ctx.check(PERM.manageSource));
requestConnectionBind(ctx, { connectionId, options: { folder } });
// later, from another permission-checked operation:
requestConnectionUnbind(ctx, { connectionId });
// or, to disconnect and delete the stored credential:
requestConnectionRevoke(ctx, { connectionId });
```

The platform runs it once the operation commits, as the person whose check passed, and tells your app
with a `connection.binding-applied` event (or `connection.binding-refused`, with the code) naming the
id the call returned. It binds through the `on-request` landing your running version declares for the
provider, so the operation and the key it grants on this scope come from that declaration, never from
the request. The connector validates and normalises `options`; a rebind keeps the options it does not
name. An unbind drops the binding and takes the landing key back on this scope, keeps everything the
scope already landed, and is idempotent. The scope's own connection is reachable, and one of the team's
that the person who connected it has shared with this scope; any other is refused as an unknown one is.
A landing declared for every install is not bound this way: the platform's connector pass binds it, and
a request for it is refused ([which one to choose](/concepts/permissions#a-provider-s-connections-connection-landings)).

An unbind keeps the credential. To disconnect a source for good, ask for a **revoke**: it unbinds the
connection, takes back every key it holds on this scope, and revokes it, which deletes the stored
credential. Your app hears `connection.revoked` only once the credential is deleted, so it can tell the
person their login is gone; anything short of that is `connection.revoke-refused`, with the code and
whether the platform gave up. A repeat answers revoked again. Only the scope's own connection can be
revoked; the tenant's connection, or another scope's, is refused as an unknown one is. Connecting the
same account again makes a new connection. The platform's backups keep a copy of the encrypted
credential until they age out. If the platform restores its directory from an older backup, the revoke
is applied again and the credential deleted again, as long as the directory it restores over still holds
the revoke. A lost directory restored from scratch, or one already restored from a backup older than the
revoke, forgets a revoke made since that backup, as it forgets every other change made since then.

An unbound connection still holds its credential, so to find what earlier disconnects left, list the
scope's own live connections, bound or not, from the worker after your operation's check:

```ts
import { listOwnConnections } from '@substrat-run/vertical-host';

const { connections } = await listOwnConnections({ controlPlaneUrl: env.CONTROL_PLANE_URL, tenantId, scopeId });
// [{ connectionId, provider, label, createdAt, bound }]
```

It answers those five fields and nothing else: never the credential, nor anything read from it or from
the provider. A revoked connection, the tenant's connections and another scope's are never listed. It
is the bindings read below asked with `connections: true`, so it is refused where that is.

`listBindings` is what a settings screen shows for the scope's source: "last synced", and the last
error.

```ts
import { listBindings, syncConnections, ConnectionRequestError } from '@substrat-run/vertical-host';

const access = { controlPlaneUrl: env.CONTROL_PLANE_URL, tenantId, scopeId };
const { bindings } = await listBindings(access);
// [{ connectionId, provider, status, options, boundAt, lastSyncedAt, lastError: { at, message } | null }]
```

It lists the scope's **own** connections that are bound to it — never another scope's, and not a
tenant-wide connection bound here, whose sweeps cover every scope it lands in and so cannot say how
this one fares. `status` is the connection's (`expired` or `error` asks for a reconnect).
`lastSyncedAt` is the last sweep that completed, and `lastError` the last that failed, in the
platform's words with a reference staff can trace; the provider's own answer is never in it.
Only sweeps since `boundAt` count, so a rebind starts afresh. Sweep records are kept 14 days, so a
`null` means none in that window, not necessarily never, and `lastError` can be older than
`lastSyncedAt`: compare the two to tell a past failure from a current one. A binding nothing polls
(its sweep is skipped, or unsupported for that binding) reads `null` in both, as one not swept yet
does.

Ask with `health: true` for how each binding fares as its connector keeps it, and for the tenant's
connections bound to the scope as well:

```ts
const { bindings } = await listBindings({ ...access, health: true });
// [{ …, owner: 'scope' | 'tenant',
//    health?: { caughtUp, stalled: [{ record, recordId, message, firstFailedAt, failedAt, attempts }], skipped: […], skippedTotal } }]
```

`health` is per binding, which is why a tenant's connection can be listed with it; that one's
`lastSyncedAt` and `lastError` are `null`, since its sweep record covers every scope. A sweep that
moved past a record it could not land still completes, so `health` is what tells a stalled binding
from a caught-up one: `stalled` names the records a walk waits at, `skipped` (at most 20, longest
waiting first, `skippedTotal` counting them all) the ones it moved past, each with why. Only a
connector that walks a provider's records reports it — WooCommerce today; other bindings carry no
`health`. Opt-in, because a `@substrat-run/vertical-host` older than this field refuses an answer
that carries it.

## `syncConnections(request)`

A "Sync now" button (#2672): poll the scope's bindings of one provider now, instead of waiting
for the platform's next pass, and show what the poll did.

```ts
// from a permission-checked operation, as for every call here
const { bindings } = await syncConnections({ ...access, provider: 'fortnox' });
// [{ connectionId, outcome: 'landed' | 'unchanged' | 'failed' | 'in-progress', at, pending, error? }]
```

Every binding of the scope counts: a tenant's connection bound here as well as the scope's own.
The poll is the platform's own sweep narrowed to this scope, so an unchanged book lands nothing,
and each call is paced under Fortnox's request rate as a pass is. A supplier-invoice binding is also
held to a pass's budget of reads and its 90 s deadline: `pending: true` says one of them ran out and
a later pass takes the rest, while what landed stays landed. A ledger binding has neither, so its
poll runs to the end and `pending` is always false for it. The polls of a scope's bindings run one
after another inside the one HTTP request (two invoice bindings can take up to 90 s each), and a
caller that times out does not cancel them: the poll still runs and is recorded, so asking again
straight away answers `429`. Those limits are the call's own, not shared:
a poll of this scope while the platform's pass polls another scope on the same Fortnox company
paces separately, so Fortnox may answer some requests "too many" and the poll waits them out, and
every call spends a fresh budget. Ask when a person asks, not on a timer. `at` is when the
poll finished, the "last fetched" a screen shows. A `failed` binding's `error` is the platform's
words with a reference staff can trace. `in-progress` means another call writing that binding's
state (the platform's own pass, an earlier ask still running, or an event being delivered to the
connector) was under way, so nothing ran for it and nothing was recorded; ask again later. An empty `bindings` means the scope has no binding of the
provider.

A binding polled for this scope in the last minute refuses the whole call with `429`; nothing is
queued, so ask again later.

To sync one binding of several, name its connection (#4856), the `connectionId` `listBindings`
answers for it:

```ts
const { bindings } = await syncConnections({ ...access, provider: 'fortnox', connectionId });
```

Only that binding is polled, and only its own last minute refuses the call, so a screen can show
and sync each of two bindings of one provider apart. A connection that is not of `provider` and
bound to the scope (unknown, revoked, unbound, another scope's) answers `404` in the same words for
each. A provider whose bindings cannot be polled on request answers `501`;
today that is every provider but Fortnox. A refusal of either call
throws `ConnectionRequestError`.

## `mailInAddress(request)`

This scope's [inbound mail](/connectors/mail-in) address (#2611), or `null` when it has none. Mail sent
to it lands through the operation your manifest declares under
`connections: [{ provider: 'mail-in', … }]`, with attachment bytes stored on the entity that
operation answers.

```ts
import { mailInAddress, MailInAddressError } from '@substrat-run/vertical-host';

await scope.invoke('docs/manage-mail-in', {});   // your ctx.check
const address = await mailInAddress({ controlPlaneUrl: env.CONTROL_PLANE_URL, tenantId, scopeId });
// address?.address === 'mail+docs-x7k2…@in.substrat.run', or null when the scope has none
```

Asking for an address, rotating it and giving it up are asked for by writing: call
`requestMailInAddressChange(ctx, { action, allowlist })` from `@substrat-run/kernel` in your operation,
after its own check, and consume `mail-in.address-applied` (or `mail-in.address-refused`). Which
operation and key the address lands through is read from the manifest the scope runs; an app that
declares none is refused. The event says whether your app holds an address, never the address itself,
since whoever has it can send mail into the app: read it with `mailInAddress` when a screen shows it.
A refusal throws `MailInAddressError`.

## `mountUploadLinkRedeem(app, options)`

Mounts `PUT` and `POST` at `/api/attachment-uploads/:entityType/:entityId/:secret`, the path
`ctx.attachments.mintUploadUrl` returns, and redeems one upload link per request through the host's
`inspectUploadLink` and `redeemUploadLink`:

```ts
import { mountUploadLinkRedeem } from '@substrat-run/vertical-host';

mountUploadLinkRedeem(app, { host: () => host, node: (c) => nodeOf(c) });
```

| Request | |
|---|---|
| body | the file's bytes, read under the link's size ceiling |
| `?filename=`, `Content-Disposition` | the file name, when the link fixed none |
| `Content-Type` | the media type, unless absent or generic |
| `Idempotency-Key` | optional: 16 to 255 visible ASCII characters, with no space, `"` or `\` (a UUID or a ULID). `"…"` is read without its quotes |

The answer is `{ id, filename, contentType, size, sha256 }`: **201** when the file was stored by
this request, and **200** when the request repeats, with the same `Idempotency-Key` and the same
bytes, the redemption that spent the link, up to 10 minutes after the link's expiry. The refusals
are 400, 403, 404, 410, 413, 415 and 422. [Attachments](../concepts/attachments.md#upload-with-it)
has the table, and [A lost reply](../concepts/attachments.md#a-lost-reply) the replay's rules.

## `serveNode(app, options)` — from `@substrat-run/vertical-host/node`

Serves an app's Hono app from node, as a self-hosted install or a `src/server.ts` does. It is
`@hono/node-server`'s `serve`, plus one thing a node server cannot do on its own: completing the
upgrade of the [signal socket](/reference/app-client#when-a-read-is-asked-for-again) on
`GET /api/reads`, which tells a page when a commit changed a read it shows.

```ts
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { readSignalsOn, serveNode } from '@substrat-run/vertical-host/node';

const host = new SqliteScopeHost({ dir: './data', readSignals: readSignalsOn(process.env) });
// … mountOperations(app, operations, resolveStub, { reads: true }) as on any host …
serveNode(app, { port: 8891 });
```

| Option | What |
|---|---|
| `port` | The port to listen on. `0` takes a free one. |
| `hostname` | Where to listen. Every interface when omitted. |
| `onListen(port)` | Called once the server listens, with the port it took. |

`readSignalsOn(process.env)` reads `SUBSTRAT_READ_SIGNALS=on`, the setting the platform binds on
a hosted app by default, at its next push. **On node, signals are off by default**, and with them off every page polls, as it
does on any host without them.

**Signals on the node host cover one process.** The host notes which tables each commit wrote in
memory, so a commit made by a second process over the same files is never seen. An install that
runs several processes leaves the switch off and its pages poll. A refusal before the upgrade
reaches the page as on the hosted path: `501` with `x-substrat-live: poll` when signals are off
or the scope is not active, and `426` for a request that is not an upgrade.

The `/node` export holds node's HTTP and WebSocket servers, so a worker never imports it. Without
`serveNode` in front, `GET /api/reads` on the node host answers `501` with `poll`.

## `createModelHost(options)` — from `@substrat-run/vertical-host/model`

The platform's model host: governance around one language-model call, provider-neutral.
Master plan §5.7 / D-18 splits the AI capability in two — the model is an adapter (any row
of [`@substrat-run/model-providers`](/reference/model-providers)), the governance is the
kernel's — and this is the governance, at the host layer:

```ts
import { createAnthropic } from '@ai-sdk/anthropic';
import { createModelHost } from '@substrat-run/vertical-host/model';

const models = createModelHost({
  env,                                        // the worker's own bindings — platform-held credentials
  aiBinding: env.AI,                          // the Workers AI binding: the cloudflare row then needs no credential (bound when package.json declares substrat.usesModels)
  factories: { anthropic: createAnthropic },  // the direct rows this bundle statically carries
  guard: async ({ spec, attribution }) => {   // policy, before the bytes go out — throw to refuse
    if (await spentToday(attribution.tenant) > budget) throw new Error('daily budget exhausted');
  },
  record: (line) => console.log(line.model),  // optional: sees each line; it does not send it to the platform
});

const run = await models.run({
  spec: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8',   // whatever the tenant picked
  attribution: { tenant, scope, vertical, version, operation: 'ticket0/answer' },
  system, prompt, maxOutputTokens: 400,
});
run.text;        // the answer
run.line;        // the ModelUsageLine: your app sends it to the platform, see below
```

**Your app must send the usage line.** The model host builds the line and hands it back; nothing
sends it to the platform for you. Pass it to the operation that stores the answer, and raise it
there as a `model-usage` request, so the answer and its usage are saved in one transaction or not
at all:

```ts
// src/entry-routes.ts, with `stub` and `door` from EntryRoutes
// 1. As the person, before the call costs anything. `notes/ask` checks that they may ask.
const { prompt } = await (await stub(c)).invoke<{ prompt: string }>('notes/ask', { noteId });
const assistant = await door.service(c, 'assistant');
if (!assistant) throw new HTTPException(503, { message: 'this app has no assistant yet' });
// 2. The model call, outside any operation.
const run = await models.run({ spec, attribution, prompt });
// 3. As the app's own assistant: the answer and its line, in one operation.
await assistant.scope.invoke('notes/save-answer', { text: run.text, usage: run.line });
```

```ts
// the declared operation takes the line
import { modelUsageLine } from '@substrat-run/contracts';
input: z.object({ text: z.string(), usage: modelUsageLine }),
```

```ts
// src/module.ts
import { MODEL_USAGE_KIND } from '@substrat-run/contracts';
import { assertAllowed, ulid } from '@substrat-run/kernel';

'notes/save-answer': async (ctx, input) => {
  assertAllowed(await ctx.check(PERM.answerRecord));   // held by the assistant's role only
  ctx.sql.exec('INSERT INTO notes_answers (id, text) VALUES (?, ?)', [ulid(), input.text]);
  ctx.requestPlatform({ kind: MODEL_USAGE_KIND, payload: input.usage });
},
```

- **Check a permission before the model call.** Signing in is not a permission. With the only check in
  the operation that saves, anyone signed in can run the model, and each refused save rolls back with
  its line, so the spend is not recorded either.
- **The platform trusts the line as it was sent.** It checks the shape, the tenant and the scope, not
  the amounts. Every operation can be called by name by anyone holding its permission, so the key that
  `notes/save-answer` checks must not be in any person's role: with it, a person could write the team's
  usage up or down. Give it to a role only the app itself holds. Name that role in `SERVICE_ROLES`,
  exported from the provision module, and set `services` under `substrat.entry`, for example
  `"services": "notes:services"`. The platform then creates the account when the app is installed, and
  `door.service(c, role)` acts as it.
- **Left out, the app still works, but its calls are missing from the team's usage.** The platform
  compares each day with what Cloudflare saw and flags calls with no line. It does not add them.
- **Send every line once.** That includes `transcribe`, and a call whose answer you throw away. An
  operation that can run twice for one answer must raise the line only the first time, since each
  request is recorded as its own use.
- **`tenant` and `scope` in `attribution` are the ones the request is for.** The platform refuses a
  line that names another scope.
- **A `record` option alone is not enough.** It is called with each line, which is useful for a log
  or a budget of your own. A `record` that only logs sends nothing.
- **At most 32 requests wait in a scope.** Past that, `ctx.requestPlatform` refuses and the save fails
  with it. The platform collects them on its own. `substrat serve` does not collect usage
  lines, so a local scope reaches the limit after 32 answers.

[`demos/ticket0`](https://github.com/substrat-run/substrat/tree/main/demos/ticket0) answers as its
own `assistant` account in `harness/entry-routes.ts` and sends the line in `ticket0/record-answer`
(`src/module.ts`).

**No provider key.** An app that answers with a model declares `"usesModels": true` under
`substrat` in its `package.json`. A push then binds the platform's model runtime to the
worker as `env.AI`, versioned with the code like `outbound`; without the declaration there is no
binding. The Cloudflare row then runs with no credential on the script, and the platform's own
account pays. `demos/ticket0/harness/entry-routes.ts` (`modelHostFor`) is a worked example.

**Locally, under `substrat dev`.** A local Node server has no `env.AI`, so it reaches the same
`cloudflare` row over HTTP: `createModelHost({ env: process.env })`. For a project that declares
`usesModels`, [`substrat dev`](/reference/cli#dev) sets `CLOUDFLARE_AI_BASE_URL` and
`CLOUDFLARE_AI_API_TOKEN` to a relay on `127.0.0.1`. The relay reaches Workers AI through the
control plane on your `substrat login`, for one workspace you belong to. No Cloudflare token is
set anywhere on your machine, and each call is a line on that workspace's model usage ledger with
version `substrat-dev`.

**Locally, under `substrat serve`.** A worker served in workerd has no `env.AI` either, so a
model host built as above (`aiBinding` only when `env.AI` is there) takes the same HTTP row:
[`substrat serve`](/reference/cli#serve) puts the same relay's two values in the served worker's
vars, with the same workspace, ledger and version.

What it does, in order: resolve the spec against **platform-held** credentials (only the
row's own variables — never a per-install token); consult `guard`; run; turn the AI SDK's
usage into one `ModelUsageLine` — token counts as the provider reported them
(`reported: false` and zeros when it reported none; never an estimate that becomes a
bill), `listUsd` from the rate card on our side (`null` for a model the card does not
know — unpriced, not $0), and the **five fixed attribution keys** `tenant / scope /
app / version / operation` (the smallest per-request metadata limit among the
providers we route through is five, so a sixth key is refused at the line rather than
silently dropped on the wire). A `record` that throws fails the run: a call that could not
be recorded must not look like one that was.

**Tools and conversations.** Instead of `prompt`, a request may carry `messages`, a
conversation oldest first and ending with the user's turn (exactly one of the two). It may
also carry `tools`: each is `{ description, input, execute }`, where `input` is a Zod schema
the model's arguments are parsed with and `execute` is your code, running with your
authority. A tool call runs `execute`, hands its result back to the model, and the run goes
on, up to `maxSteps` model calls (default 4, at most `MODEL_MAX_STEPS`, 8). The guard runs
**once**, before the first call: a request with tools is one decision to spend. The usage
line covers every step, priced per step. `run.steps` lists each model call with the tool calls
it made and their results, which is what a turn record or a "query it ran" view shows.

```ts
const run = await models.run({
  spec, attribution,
  system,
  messages: [{ role: 'user', content: 'Why do uploads fail?' }],
  tools: {
    list_findings: {
      description: 'List the team’s open findings',
      input: z.object({ limit: z.number().int().max(25).optional() }),
      execute: async ({ limit }) => ({ findings: await readFindingsAsTheCaller(limit) }),
    },
  },
  maxSteps: 4,
});
run.steps;       // [{ text, toolCalls: [{ callId, tool, input }], toolResults: [{ callId, tool, output }] }, …]
```

**Decisions.** `decide` asks a decision model named, typed questions about a state, and gets a
probability for each allowed answer. It is governed like `run`: the guard first, one line per
call, priced on our side (input tokens only, output is free).

```ts
const decision = await models.decide({
  spec: 'cloudflare:@cf/cloudflare/clef-2',
  attribution,
  state: { subject, body },                       // text, or JSON
  questions: {                                    // 1 to 64
    spam: { type: 'yesNo', instructions: 'Is this unsolicited bulk mail?' },
    team: { type: 'choice', instructions: 'Who should handle it?', options: { billing: 'Payments and refunds', support: 'Everything else' } },
    urgency: { type: 'score', instructions: 'How urgent is it?', levels: ['can wait', 'this week', 'today'] },
  },
});
decision.answers.spam.probability;                // 0 to 1
decision.answers.team.option;                     // 'billing' | 'support', typed from the options
decision.answers.urgency.probabilities;           // one per level, lowest first; .value is the weighted level
decision.line;                                    // send it, as for run
```

- **When to use which.** A rule, when the answer follows from the data: a field is empty, a date
  has passed. `decide`, when it takes judgement but the answer is one of a few you can name: is
  this spam, which category, how urgent. `run`, when the answer is text.
- **You set the thresholds.** `decide` returns probabilities, never a verdict. Where 0.8 becomes
  "spam" depends on your own labelled examples: measure it on them before relying on it. A
  probability near 0.5 means the model is unsure, and `confidence` comes from the shape of the
  distribution, not from a second check.
- **It refuses rather than guesses.** A spec that is not a decision model is refused before the
  guard, and so is `run` or `transcribe` on one. A reply with an option you did not offer, a
  missing answer or a probability out of range throws `DecisionReplyError` after the line is
  recorded, with `error.line` on it: send that line too.
- **A long text state may be cut.** The provider shortens a text state that does not fit the
  model's context window and does not say so. `decision.mayBeTruncated` is true when the input
  filled the window.
- **Only on the Workers AI binding**, like `transcribe`: a host without `aiBinding` refuses. Clef
  (`clef-2`, `clef`, `clef-flash`, `clef-omni`) is the decision-model family the platform knows; the
  state is text or JSON, not images or audio.
- **A reply with no token count is still billed.** Its line counts the bytes of the request the host
  sent (`unit: 'request-byte'`) and is priced as an estimate from the model's input rate, at four
  bytes a token, as `transcribe` prices audio from its bytes. It is capped at the model's context
  window at the same basis, since the provider reads no more than that.
- **Testing without a model.** `scriptedDecisionBinding(script)`, from the separate
  `@substrat-run/vertical-host/model/testing` entry so a production entry cannot pick it up, stands
  in for `env.AI` and answers from a script, through the real host, so the guard runs and a line is
  recorded:

```ts
import { createModelHost } from '@substrat-run/vertical-host/model';
import { scriptedDecisionBinding } from '@substrat-run/vertical-host/model/testing';
const models = createModelHost({
  env: {},
  aiBinding: scriptedDecisionBinding(({ state }) => ({
    spam: { probability: String(state).includes('WIN') ? 0.97 : 0.02 },
    team: { option: 'support' },                  // probabilities 1 and 0 unless given
    urgency: { probabilities: [0.1, 0.6, 0.3] },
  })),
});
```

`status(spec)` answers a settings screen — is this row configured on the platform, and
what is it missing — without running anything.

It lives **around** operations, not on `OperationContext`: a model call is a multi-second
network round-trip, and holding a scope's transaction open across it would be the
"no network in module code" rule broken from the inside. An app calls it from its
harness and records the result through its own operations. Margin is not here either —
the line carries list price; the platform's rate lives beside entitlements.

## Trusting the edges

The code that reads what the router asserted about a request, and writes that assertion down.
It lived in the kernel until #1978; nothing in it needs a kernel guarantee.

- **`readRoutedNode(headers, options)`**, **`RouterAssertionError`** — the app's side of
  the router contract: read the `(tenant, scope, surface)` the router asserted over its service
  binding. A request with **no** assertion is legitimate — that is a standalone deploy — so it
  answers `null`; a present but unsigned, incomplete or malformed one throws.
- **`readRoutedGeo(headers, options)`** — the client's country, ISO 3166-2 region and continent
  the [router](/platform/router) asserted (#3708), trusted on `readRoutedNode`'s terms and with its
  options, and empty otherwise. It never throws. With `allowUnsigned` (a local run) it reads the
  headers as sent, so a test sets them with contracts' `routedGeoHeaders`.
- **`invocationLog(options)`**, **`withInvocationLog(worker, options)`**, **`invocationStampOf`**
  — one structured log line per invocation, stamped with the tenant and scope the router
  asserted: the two dimensions Cloudflare cannot record, because observability is keyed on the
  script and one app's script serves every tenant that installed it. A successful request
  otherwise emits no log event at all, so this line is what gives a tenant-facing log view any
  rows. The stamp is written from `readRoutedNode`'s *verified* answer, never from the header: a
  forged tenant would file chosen text on somebody else's dashboard, and an un-routed local
  invocation writes nothing. `withInvocationLog` is the same stamp around a whole module
  worker's `fetch`, and it is what the platform wraps every uploaded app in (#1893).
  Mounted as middleware, `app.use('*', invocationLog({ routerSecret }))` **first** on a Hono
  app, it writes the line itself when nothing outside stamped the request, and steps aside when
  something did: the two share one stamp per request through `invocationStampOf`, so a request
  is never logged twice. `pnpm lint:invocation-log` refuses a missing, late or secretless mount
  (#1418). The line's shape, `InvocationLogLine`, is the kernel's
  ([`invocation-line.ts`](/reference/kernel#trusting-the-edges)), re-exported here.
- **`requestIdOf(c)`** — the id the stamp minted for the request a Hono context serves
  (#2192), or `undefined` on a request nothing stamped. The same value goes out on every
  response the stamped request gets, as `x-substrat-request-id` (`REQUEST_ID_HEADER` in
  contracts), and on every problem body the platform renders for it, as `requestId`: it is the
  line's `invocationId`, the id the dashboard's request view opens. For an app to repeat in
  an envelope or a log line of its own; `ctx.requestId` is the same value inside an operation.
- **`assertPlatformCall`**, **`PlatformCallError`** — is the platform itself calling? Defined
  in [`@substrat-run/contracts/wire-auth`](/reference/contracts#subpaths-that-import-nothing),
  because the control plane checks it too, and re-exported here.
- **`kickFlags(setHeader)`** — both response flags that ask the router to act on a scope now
  rather than at the next sweep, as the scope stub options that raise them.

## License

AGPL-3.0-only (dual-licensed commercially).
