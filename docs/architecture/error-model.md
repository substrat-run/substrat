---
status: built
layer: kernel
description: One error model — RFC 9457 problem+json, a closed code taxonomy, typed throws that survive the RPC hop.
---

# The error model — problem+json, a closed taxonomy, and errors that survive the hop

Status: **built** (v0.4 — phases 1–4 shipped: the registry, `SubstratError` and `toProblem`
live in `@substrat-run/contracts` `errors.ts`, failures cross the ScopeDO hop as a value, and
every app serves `application/problem+json`; phase 5's pattern half is done — the control
plane matches no message; phase 6 is under way — `control-plane-api` answers every refusal a
route makes itself as a problem document, and the other surfaces listed in §5 item 6 follow —
and the `error` duplicate and `SlotUnavailable` are what remains after it)

> Answers issue [#113](https://github.com/substrat-run/substrat/issues/113), the first item
> of the [#132](https://github.com/substrat-run/substrat/issues/132) tracking list — and the
> one the rest of that list queues behind, because conflict bodies (#129), replay bodies
> (#116) and limit bodies (#130) are all *this* document's vocabulary spoken by another
> feature. Companion to [api-surface.md](api-surface.md) (the OpenAPI
> emit this lands in) and [kernel-design.md](kernel-design.md).

## 0. The gap this closed

Substrat had no error model. It had seven copies of one, none of them typed.

Every app hand-rolled the same `onError` handler, matching on **error message text** to
choose a status code:

- `callout/routes.ts:23-31` (that demo has since been removed)
- `meridian/server.ts:176-180` (that harness has since been removed, #3378)
- [`manyfold/routes.ts:27-42`](../../demos/manyfold/src/routes.ts#L27-L42)
- plus shop, rally, todo and handlebar (rally and handlebar since removed) — **and the scaffold template**
  ([`create-substrat/template/src/server.ts:49-52`](../../packages/create-substrat/template/src/server.ts#L49-L52)),
  which is what made this a replicator rather than a fixed-size cleanup.

The control plane did the same thing at greater scale and had already written its own
successor into a comment ([`control-plane-api/src/errors.ts`](../../packages/control-plane-api/src/errors.ts)):

> It is still text. The durable fix is typed errors on `HostAdmin` — a tagged union the
> adapters throw and this reads.

Three consequences, all live at the time:

1. **The API surface documented no failures.** [`openapi.ts:57-62`](../../packages/contracts/src/openapi.ts#L57-L62)
   emitted `400/401/403/404` with a prose description and **no schema**. Every operation
   documented its success shape and was silent about every way it can fail — precisely the
   half a generated SDK, an MCP tool, or a build agent needs most.
2. **`instanceof` does not work.** Manyfold's comment names it: the op error crosses the
   `ScopeDO` RPC boundary and is rebuilt as a plain `Error`, so `instanceof
   PermissionDenied` is false in production and a denial degrades to a `400`. The seam is
   [`scope-do.ts:328-331`](../../packages/adapter-cloudflare/src/scope-do.ts#L328-L331):
   `err.constructor === Error ? err : new Error(err.message)` — the subclass and every own
   property are dropped by our own code.
3. **`500 internal error` is not actionable** — for a human, and much less for an agent
   that could self-heal from `validation_failed on field 'email'`.

## 1. The wire format: RFC 9457, with one extension that earns its place

Errors serialize as `application/problem+json` ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)):

```json
{
  "type":   "https://substrat.net/errors/permission-denied",
  "title":  "Permission denied",
  "status": 403,
  "detail": "permission denied: customer:manage",
  "code":   "permission_denied",
  "permission": "customer:manage",
  "error":  "permission denied: customer:manage"
}
```

- **`type`** is the canonical identifier and it **resolves** — to the docs page describing
  that failure and what to do about it. An error that documents itself is the whole point
  of choosing a URI over an integer.
- **`code`** is the same identity as a short slug. Yes, this is redundant with `type`, and
  the redundancy is deliberate: `type` is what the RFC standardises on, `code` is what
  people actually `switch` on. Both are generated from **one registry entry**, so they
  cannot diverge — the redundancy is in the wire format, never in the source.
- **`detail`** is today's `err.message`, verbatim. Keeping it verbatim is what lets §5
  land without a flag day.
- **`error`** duplicates `detail` for one deprecation window. Every existing SPA reads
  `{ error }`; RFC 9457 explicitly permits extension members; so phase 3 ships **without
  breaking a single client**. It is removed on a stated date, not "eventually".

Per-code extensions (`permission`, `field`, `errors[]`, `entity`, `retryAfter`) are declared
per entry, not free-form.

### 1a. `about:blank` — the body for a status and nothing else

**Added in v0.4, because phase 4 could not be written without it.** Two shapes of failure
reach a transport that the taxonomy cannot name:

- **A throw nobody typed.** Every app answers one with the caller's 400 and relays
  the message, deliberately (#559: an unrecognised throw must not claim to be the
  platform's fault, because the control plane relays the status and retries 5xx). That
  status is a decision about *blame*; it is not a claim about what went wrong.
- **A status raised somewhere else.** A downstream app's own refusal relayed by the
  control plane, a Durable Object fault the runtime named (502 — a status the catalog does
  not have and should not grow).

RFC 9457 §4.2.1 already answers this: `type: "about:blank"` means "no semantics beyond the
status code", and the title is then the status phrase. So those bodies are

```json
{ "type": "about:blank", "title": "Bad request", "status": 400,
  "detail": "the club is closed on 2026-08-25", "error": "the club is closed on 2026-08-25" }
```

and **`code` is absent**, which is why `problem.code` is optional in the schema. It is
present exactly when `type` names a registry entry.

The alternative was a status→code map, and it is worse in the only place it matters: a
generic 400 rendered as `validation_failed` is a lie a client would act on, and the
taxonomy is closed (§2) precisely so this is not where it grows. The absence also does
useful work — **a body with no `code` is a throw site nobody has typed yet**, visible from
the outside, which is the phase-5 to-do list writing itself.

## 2. The taxonomy is closed — and small

A tagged union in `@substrat-run/contracts`. Closed, because an open one is a suggestion:

| `code` | Status | Raised when |
|---|---|---|
| `unauthenticated` | 401 | No session or bearer token. |
| `permission_denied` | 403 | `ctx.check` refused. Carries `permission`, and `entity` for per-entity checks. |
| `forbidden` | 403 | Policy refusal that is **not** about the caller's permissions — sandbox violations, `deploy refused:`. Carries `reason`. |
| `not_found` | 404 | The addressed thing does not exist — including K-3's fail-closed case, where it exists under another tenant and must read as absent. |
| `conflict` | 409 | Well-formed, but conflicts with current state: illegal transition, `already taken`, immutable-after-export, `not active`. Carries `reason`. |
| `validation_failed` | 400 | Input did not parse. Carries `errors: [{ path, message }]`, mapped from the Zod issue list. |
| `precondition_failed` | 412 | Reserved for `If-Match` (#129). Declared now, unused, so that feature adds no vocabulary. |
| `rate_limited` | 429 | Over a request budget (#130): the router, or `vertical-host`'s `rateLimit()` on a node host. Carries `retryAfter`, beside a `Retry-After` header. |
| `unavailable` | 503 | A deployment fact, not a fault in the request — e.g. `SecretBoxUnconfiguredError`, a host started without a seal key. |
| `internal` | 500 | Everything unmatched. **Generic body, always.** |

Two rules that are not negotiable:

- **`internal` never carries `detail`.** The existing posture is correct and survives
  verbatim: an unrecognised throw is by definition one whose message nobody reviewed for
  what it discloses, and this surface has cross-tenant reach.
- **`reason` is module-owned, `code` is platform-owned.** A published module may not invent a code;
  it may narrow one with a `reason` slug it owns (`conflict` + `reason: "already_exported"`).
  This is the star topology applied to failure: an app can branch on the module's reason
  without importing the module's types.

## 3. Surviving the RPC hop — measured, and it changed the answer

This is the part that decides whether the whole design is real, because it is where the
old one died. **v0.1 proposed a sentinel prefix on `message`, and then guessed that
`name` would be a cleaner carrier. Phase 2 measured both against workerd. The measurement
is in `packages/adapter-cloudflare/test/contract-data.test.ts` and it says:**

> Across the `ScopeDO` boundary, **only `message` survives.** `name` is not a second
> channel: setting it on the rewrapped error does not deliver a `name` on the far side —
> workerd folds it into the message as `"<name>: <message>"` and resets `name` to
> `'Error'`. Own properties do not survive at all.

That kills the `name` carrier outright: adopting it silently rewrites every error message
on the Cloudflare path (`permission denied: perm:use` becomes `PermissionDenied:
permission denied: perm:use`) for every log line, every app's `onError`, and every
UI string. It was tried, the test caught it, and it was reverted.

It also weakens the message sentinel, which remains mechanically possible — `message` is
a carrier — but is only *safe* if every reader decodes it before display. There is no
single place to do that: `host.ts` obtains the stub and calls it directly from dozens of
sites, so a sentinel would leak into whatever forgets. Wrapping the stub in a decoding
proxy is conceivable and was not attempted; an RPC stub has delicate property and
disposal semantics, and that is a real change rather than a two-line one.

**So the successor was promoted from contingency to plan, and then built.** Structure
crossing this boundary travels as a **value**, not as a throw: `ScopeDO.invoke` returns
`{ result, platformRequests, failure? }`, where `failure` is a `WireFailure` — name,
message, code, extensions, plain JSON. The coordinator rebuilds an error from it and
throws THAT, so the envelope is the wire's shape and never the API's: every caller above
`host.ts` still writes `try`/`catch` exactly as before.

**It is opt-in per call, and that is what makes it deployable.** The coordinator passes
`failureEnvelope: true`; a ScopeDO instance still running older code ignores an unknown
trailing argument and throws exactly as it always did, which the coordinator still
handles. The reverse skew cannot silently swallow an error either: without the flag the
DO throws. No flag day, and no window where a failure reads as a success.

**What it deliberately does not do.** The rebuilt error is a `SubstratError` wearing the
original `name`, NOT an instance of the class that was thrown — contracts cannot import
the kernel, and reviving arbitrary classes across a wire is a capability nobody should
want. `instanceof PermissionDenied` stays false on this path and always will. That is
the wrong question; `errorCodeOf` is the right one, and every consumer in the repo asks
it that way.

**Converted since: every RPC a caller's refusal crosses.** `invoke` carries the envelope as
an opt-in flag; the other caller-facing ScopeDO verbs answer it through a sibling method that
returns a `DoReply` (`replyOf` DO-side, `unwrapReply` in the coordinator): the console's
`introspectTableReply` / `introspectQueryReply`, and the attachment verbs `attachmentAddReply`,
`attachmentListReply`, `attachmentAuthorizeReply`, `attachmentRemoveReply` and
`systemAttachmentAuthorizeReply`. Before the attachment verbs moved, a gate refusal reached a
app on Cloudflare as a bare `Error`. "permission denied: …" was then 403 only because
`vertical-host` read the sentence, while a delivery-admitted read's refusal, whose sentence
names no permission, answered 400. On the pure adapter both were thrown in-process with their
code. `attachmentRefusalContractSuite` now holds the two adapters to the same answer.

**Kept for the deploy-skew window, then deleted.** Each converted verb keeps its throwing
original — `introspectTable`, `introspectQuery`, `attachmentAdd`, `attachmentList`,
`attachmentAuthorize`, `attachmentRemove`, `systemAttachmentAuthorize` — for a coordinator
isolate from before #113, which calls them while a deploy rolls out and reads the bare
sentence it always read. No current coordinator calls them. The other direction fails loudly:
a new coordinator reaching a ScopeDO still running older code finds no `…Reply` method, and
the call throws rather than answering wrong. An upload in that window deletes the bytes it
wrote and records no row. It is the same trade the `introspect*` pair made. They go with the release that
deletes `vertical-host`'s sentence patterns (§5, phase 4), since both exist for the same old
callers.

Still throwing, deliberately: the platform-internal verbs `runPurgeSweep`, `importDumpChecked`,
`discardKeptCopy` and `wipeCarried`. No caller-facing refusal crosses them, and the carry verbs
already answer their expected refusal as a value.

## 4. Where it lands

- **`@substrat-run/contracts`** owns the registry, the Zod schema, `SubstratError`, and
  `toProblem(err): Problem` — one function replacing seven `onError` bodies plus
  `mapError`.
- **`openapi.ts`** gives `ERROR_RESPONSES` a body: `content: { 'application/problem+json':
  { schema } }`, generated from the same Zod object that validates it. D-22 cashed in a
  third time — the document cannot drift from the enforcement because they are the same
  object.
- **The scaffold template** adopts it in the same PR as the apps. Otherwise the
  replicator keeps running and the next generated app needs migrating on the day it
  is born.

## 5. Rollout — six phases, no flag day

1. **Contracts.** Registry, schema, `SubstratError`, `toProblem`, OpenAPI wiring. Purely
   additive; nothing throws it yet, nothing breaks.
2. **Kernel + adapters.** `PermissionDenied` becomes a `SubstratError` subclass — same
   name, same message, now with `code`; `SecretBoxUnconfiguredError` likewise.
   `errorCodeOf` reads a code by shape, and `vertical-host`'s classifier consults it
   before its message patterns. **The RPC seam is NOT solved here** — see §3: it needs
   the envelope, which is its own change. Converting the remaining bare `Error` throw
   sites in the adapters is phase 2b, mechanical and message-preserving.
3. **The wire.** Failures cross the ScopeDO boundary as a value (§3), so a code and its
   extensions reach the coordinator intact. `vertical-host`'s classifier reads the code
   before its message patterns.
   - **3b — parse failures carry their fields (#831).** A `ZodError` holds no
     `extensions`; it holds `issues`, and `toWireFailure` dropped them, so
     `validation_failed` crossed the hop as a code with no fields and the list survived
     only as JSON inside `message`. That became load-bearing with #893, which moved the
     declared-input parse to the scope door: on `adapter-cloudflare` the refusal is now
     raised *inside* the DO, while the same operation under `adapter-sqlite` throws
     in-process with `issues` intact. Structured in a scenario test and bare in
     production is the worst of the two available failures, so `toWireFailure` maps them
     onto the declared `errors` extension and `inputParseContractSuite` asserts it on
     both adapters.
4. **Transports — built.** `mapError` and every app `onError` read `code` first, and
   the bodies are problem documents served as `application/problem+json`, still carrying
   `error` (§1) so no client broke. Three things this phase turned out to be, none of them
   in the sentence it started as:
   - **The patterns did not survive as a fallback so much as get deleted.** A regex table
     kept beside typed throws is a table nobody maintains, so the throw sites were typed
     instead: 73 raw `new Error(...)` across the six apps became `substratError`, and
     the two platform refusals every app had independently hand-matched — `unknown
     operation`, `operation not entitled` — were typed in the adapters and the kernel
     where they are raised. Seven hand-rolled `onError` handlers are now one line each.
     What is left of the control plane's table is 23 patterns over untyped `HostAdmin`
     throws, and it names a **code** per row now rather than a status, so the entry says
     what the failure IS and the status follows from the catalog.
   - **`vertical-host`'s own sentence patterns are deprecated, then deleted** (#113).
     `classifyError` still read "permission denied", "not found|unknown scope" and
     "invalid transition|immutable" off a throw that declared nothing. Every platform
     producer of those sentences is typed, and so are the scaffold template's two and the
     control-plane client's unknown-scope gate. What is left is an app's own untyped
     throw, whose status would move silently to 400, so the patterns stay one release and
     each match logs `vertical-host.untyped-refusal`, naming the code to declare: once
     per code and first 120 characters of the sentence (logged cut to those 120), and at
     most 100 lines per isolate, so neither the count nor the size of what an isolate
     every tenant shares retains can grow. The release after that deletes them.
   - **`about:blank` had to exist first** (§1a) — otherwise the phase's own fallback would
     have had to fabricate a code.
   - **One refusal is deliberately still hand-answered.** `engine-booking` publishes
     `SlotUnavailable` with its own `code = 'SLOT_UNAVAILABLE'`, which the racket-club
     demo's two clients switched on. A published module surface evolves additively only, so retyping
     it is a dual-emit through a deprecation window, not a line in a transport change; that
     demo's `routes.ts` answered it by hand and said why. The demo is gone (2026-09), so no
     in-repo route answers it today — the next app composing `booking` inherits the
     same hand-answer until the module retypes it.
5. **Cleanup — the patterns are gone; the rest is open.** Every `HostAdmin` refusal the
   control plane used to match by message is typed where it is thrown, on both adapters, and
   the contract suite asserts its code; `mapError` has no table left, so an untyped throw is
   the generic 500 and a new one is visible in its first test. Typing a refusal raised INSIDE
   a Durable Object needed the §3 envelope as well as the code: `ControlPlaneDO.reply` and
   the ScopeDO's `…Reply` methods answer a failure as data, and the coordinator throws it.
   Refusals that no pattern ever matched, and so answered the generic 500 for a request the
   caller could fix (reaping a tenant that is not deleting, a hostname bound elsewhere, an
   unknown org, …), are typed the same way. A genuine internal failure stays untyped: a
   store write that did not land, attachment bytes missing from the blob store, and a failed
   migration, whose message carries the migration's own error text.
   The scope gate's refusals reached an app's own surface untyped, where the app
   answered the caller's 400. They now carry a `reason` (`SCOPE_GATE_REASONS`). The control
   plane answers them as themselves: `409` naming the status for a non-active tenant or
   scope, `404` for a scope with no tenant record. An app answers them exactly as the
   router answers a hostname with no serving scope: `404 not_found` with
   `NO_APPLICATION_DETAIL`, whatever a mapper decided, so a request that raced a suspension
   reads as one the router refused. An unknown table is `404` on both surfaces.
6. **Every refusal, not only every throw.** Phases 4 and 5 made `onError` answer a problem
   document, and `onError` only sees a throw. A route that decides a refusal itself —
   `unknown scope`, `forbidden`, `… is not configured on this control plane` — answered
   `c.json({ error }, status)` as `application/json`, so whether a client got the contract
   depended on HOW the failure was raised. `control-plane-api` had 231 of them.
   - **`control-plane-api` — built.** A route refuses through `refuse(c, code, detail)` (the
     status follows from the catalog) or `refuseStatus(c, status, detail)` (`about:blank`: a
     relayed `ControlPlaneError`, or a status the taxonomy has no code for — 501, 422, 502).
     Statuses and the `error` sentence are unchanged at every site, and every member a route
     carried beside `error` (`probe`, `operationId`, `exportBreaks`, `issues`, a downstream
     `detail`, …) is carried verbatim. The lake query's 400 also gains the declared `errors`.
     Where the API is the top-level app (the node server, a self-host), a request no route
     matches is a `not_found` problem rather than Hono's text 404; the hosted worker mounts it
     under `/api`, and Hono never calls a mounted app's `notFound`, so there the worker's own
     fallback still answers, as before.
     **Two witnesses, covering different things.** The API logs
     `control-plane.non-problem-refusal` (method, route pattern, status — never the raw path,
     never the body) whenever it answers 400 or more with any other media type, and the
     package's test setup fails the test in which that happened: that covers every refusal a
     test *reaches*, whatever produced it, and in production it is the line an operator
     searches the worker's logs for. It does not cover a branch no test reaches — 109 of the
     267 refusals in `api.ts` (about 41%) when this landed — so `test/problem-source.test.ts`
     scans `api.ts` itself, reached or not. It judges the status argument of every `.json(`,
     `.text(` and `.body(` and the init of every `new Response(` / `Response.json(`, refusing
     a status of 400 or more outside the problem helpers; and it refuses outright each
     construct whose status it could not judge — `c.status(`, `c.newResponse(`, `c.html(`, a
     generic `c.json<T>(`, a `Response` init held in a variable or written as `{ status }`.
     `api.ts` uses none of them, so a refusal can only be written there in a shape the scan
     reads. It is a scanner rather than an AST walk (the workspace's `typescript` is the
     native 7.x compiler, with no JS API), and it skips strings, templates, comments and regex
     literals; an unterminated one fails the test with its line rather than hanging.
   - **`vertical-host` — built.** `/internal` and the live-read route refuse through
     `refuse(c, code, detail)` (`validation_failed`, `unauthenticated`, `forbidden`) or
     `refuseStatus(c, status, detail, headers?)` (`about:blank`: the 501 "this deployment
     cannot …" family and the live 426). Statuses, the `error` sentence and the
     `x-substrat-live` header values are unchanged; the media type is served with `c.body`.
     `test/refusals-problem.test.ts` reaches every one of those routes and holds
     `index.ts` and `live.ts` to writing no bare `.json({ error` again.
   - **`adapter-cloudflare` — built.** The live-read refusals answer `application/problem+json`
     through `liveRefusal` / `liveRefusalStatus` (`live-reads.ts`, shared by the coordinator's door
     in `host.ts` and the scope's `fetch` in `scope-do.ts`): `forbidden` for the 403, `about:blank`
     for the 404, 426 and 501, `internal` for the three 500s a missing or unreadable assertion
     raises, which carry no `detail` — that fault is this package's, so `liveRefusal` writes the
     sentence to the log (`console.error`) and keeps it off the wire. Statuses and the
     `x-substrat-live` values are unchanged, as is the `error` sentence everywhere except
     those three 500s, which no longer carry it; the 101 upgrades are untouched. `test/live-reads.test.ts` holds the media type, status,
     header and detail of each refusal, the DO's own ones by fetching the stub directly.
   - **`apps/control-plane` worker (non-relay routes), CLI auth, dashboard 401s — built.** The worker's own
     refusals answer `application/problem+json` through `refuse(code, detail)` / `refuseStatus(status, detail)`
     (`apps/control-plane/src/problem.ts`): the `/api` 401 rewrite that names why a session was refused, the
     support-identity 401, the members surface (`unauthenticated`, `validation_failed`, `not_found`, `conflict`;
     the 501 "no roster store bound" is `about:blank`), the builder identity lookup (`forbidden`,
     `validation_failed`) and the CLI login broker's token exchange (`validation_failed`). The dashboard's three
     bare `/api/me` and support-identity 401s go through its existing `problem()` envelope, so they carry
     `requestId`. Statuses and the `error` sentence are unchanged. `test/problem-refusals.test.ts` (control
     plane) and `test/request-id-route.test.ts` (dashboard) hold the media type, the schema, `code` and
     `error === detail`, each refusal beside the success of the same route. Left alone on purpose: the
     CLI broker's browser-facing `GET` (a `text/plain` page for a person, not an API answer).
   - **`apps/control-plane` worker relay routes — built (#2928).** A route K-58 step 7 retired answers 410
     `about:blank`, its `detail` naming what an app writes instead. `/internal/drain-scope`, `/internal/email/*`,
     `/internal/connections/*`, `/internal/mail-in/address`, the connector callbacks and the relay gateway
     (`relay-caller.ts`) answer `application/problem+json`: a refusal the route decided by its code
     (`forbidden`, `validation_failed`, `not_found`), one a relay error class threw by its status, and the
     connection relay's `probe` beside the problem's members. Statuses and sentences are unchanged. The worker's
     `app.onError` answers a throw no route caught: a `SubstratError` by its own code and status (a typed 409 or
     503 is answered as one, where Hono answered a text 500, matching control-plane-api's `mapError`), anything
     else as `internal` 500 with no `detail` — a `ZodError` included, since there it is the server failing to
     parse its own data. `test/problem-refusals.test.ts` holds the documents and that `worker.ts` and
     `relay-caller.ts` write no bare `{ error`.
   - **The relay error classes' codes — built (#2968).** `ConnectionRelayError`, `ConnectUrlRelayError`,
     `TenantMailRefusal` and mail-in's `MailInError` carry the code their status does (`codeForRefusalStatus`:
     only the code the catalog answers at that status, 403 as `forbidden`), so their refusals answer with it;
     413, 422, 501 and 502 stay `about:blank`, and so does the tenant send's 503 when a connection could not be
     asked, since nothing proves the platform refused. A coded `TenantMailRefusal` is attributed to the platform
     on the email drain. `vertical-host`'s four relay readers expose the
     code as `problemCode` (never `code`, which `errorCodeOf` reads), `undefined` against an older control plane.
   - **`apps/builder` — built.** The node server (`server.ts`) and the worker plus the agent DO
     (`worker.ts`, `agent.ts`) refuse through `src/problem.ts`: `validation_failed`, `unauthenticated`,
     `forbidden`, `not_found` and `conflict` where the status fits the taxonomy, `about:blank` for the
     422, 500 and 503. Statuses and sentences are unchanged and `error` rides beside `detail`, so
     `web/src/api.ts` still reads them. A throw no route caught answers the same 500 in all three — the
     server's handler catch, the worker's `app.onError` and the DO's `fetch` catch-all — with no `detail`
     (the message is logged, not sent) and control-plane-api's `error: 'internal error'`; the one
     exception is the node server's malformed request body, which keeps its pre-#113 500 and the parser's
     sentence. A throw's message reaches the client only for the provider error class: on the 422,
     `/api/session`'s `modelError` and a turn's fatal `error` event alike, any other answering a stable
     sentence. `test/refusals-problem.test.ts` holds the documents, the node writer's media type, and the
     three files to writing no bare `{ error` and reading no throw's `.message` again.
   - **`apps/social-relay` — built.** Discovery's, JWKS's and `/userinfo`'s refusals, the platform surface
     (`/internal/clients` and the gate in front of it) and a path no route answers refuse through
     `refuse(code, detail)` in `routes.ts` (`not_found`, `unauthenticated`, `forbidden`, `validation_failed`);
     an unknown `/internal/*` path is the `about:blank` 501, and a throw no route caught is `internal` 500
     with no `detail` (the throw is logged). `/userinfo` announces the OAuth error in `WWW-Authenticate`
     (RFC 6750 §3): the bare `Bearer` challenge when no bearer was sent, `Bearer error="invalid_token"` when
     the token fails. Statuses and sentences are unchanged and `error` rides beside `detail`. Left alone on
     purpose: `/token`'s RFC 6749 §5.2 body, the §4.1.2.1 redirect errors back to the install, and the HTML
     error page shown when there is nowhere safe to redirect; the BankID hop was already a problem document.
     `test/relay.test.ts` holds the media type, `code`, status and `error === detail` of each refusal.
   - **`apps/vertical-egress` — built.** The egress worker's own refusals answer `application/problem+json`.
     An undeclared host and a preview or fork's subrequest are `forbidden`. Their `error` keeps the
     `outbound refused` label the body always carried, beside `detail`, `host` and `vertical`. A peer call's
     refusals are `unavailable` (no `PEER_CALLS` binding), `forbidden` (no caller identity) and
     `validation_failed` (a body that does not parse). The router's peer refusal is relayed by its code only
     where the catalog answers that code at the router's status, so a target's own refusal is `about:blank`.
     Statuses, sentences and the `x-substrat-egress: refused` mark are unchanged. A store call keeps the
     strict `storeResponse` envelope, which the scope host reads into a `StoreError`. `test/worker.test.ts`
     and `test/peer-call.test.ts` hold the documents.
   - **The repo-wide gate — built.** `pnpm lint:problem-refusals` (`tools/problem-refusals.mjs`, in CI's checks
     job) reads every route file under `apps/`, `packages/`, `demos/`, `connectors/` and `engines/`. A response built
     with a literal status of 400 or more must serve `application/problem+json` in that same call, which is what
     every problem helper's serializer does. A computed status is out of its sight; the per-package scans above
     hold those where they exist. Its `ALLOWED` list names every file still answering a refusal outside the
     helpers, with an exact count of sites, as one of two kinds. `protocol` is a body another specification owns:
     OAuth's `/token`, MCP's JSON-RPC errors, the store driver wire, a third-party API's stand-in,
     and pages written for a person. `pending` is a site not converted yet, grouped by owner area. A count that no
     longer matches is red in either direction, so the PR that converts a site deletes its entry.
   - **Still open, surface by surface:** the `pending` entries of that list: the router's text/plain hostname
     refusals, the scaffold template, the demos and two small vertical-host and vertical-auth routes, which no
     PR converts yet. `dev-issuer` is done where it applies: `/dev/token` answers `application/problem+json`,
     and so does `/userinfo`'s refusal of a missing or bad bearer (#2844), with the OAuth error in
     `WWW-Authenticate`. Its `/authorize` and `/token` stay OAuth 2.0 endpoints answering by RFC 6749 (JSON
     errors or a redirect), which the clients of the protocol parse, so they are out of scope.
   - **Then, and only then:** the `error` duplicate can go, since every client reads
     `problemDetail` (#971) and every surface answers `detail`. The members carried beside
     `error` are either declared per code in `PROBLEM_EXTENSIONS` or retired by then.

   Still open beyond this phase: `SlotUnavailable`'s dual-emit.

**The constraint phase 4 had to respect, and did:** the contract suite asserted on roughly
thirty message patterns (`/already taken/`, `/illegal scope transition/`, `/not active/`, …)
against both adapters, and this document must not turn them red on wording. Keeping `detail`
verbatim is what bought that, and typing a throw site preserves its message by construction,
so phase 4 landed with those assertions untouched. Phase 5 then moved them onto the code
(`expectRefusal(…, code)`), keeping a message match only where it tells two branches of one
code apart, and with that the regex table had nothing left to protect.

## 6. Open questions

1. **Per-operation error narrowing.** Should the model declare which codes a given
   operation can actually return, so `/openapi.json` documents `409` only where a conflict
   is reachable? This wants the same declaration seam as
   [#811](https://github.com/substrat-run/substrat/issues/811). *Leaning: not in v1 — emit
   the full set per operation, narrow once the model layer owns it.*
2. **Do we serve `/errors/{code}`?** The `type` URI is only worth a URI if it resolves.
   *Answered: yes.* `pnpm lint:problem-codes` (`tools/problem-codes-emit.mts`) writes one page per
   code to `apps/docs/errors/`, served at exactly the `type` URI, plus an index at `/errors/`. The
   facts on them (codes, statuses, titles, members, the example bodies) are read from `errors.ts`;
   the prose is keyed by code in the emitter, which refuses a code it has none for. CI re-emits
   with `--check`.
3. **`conflict` splitting.** Uniqueness conflicts and state-machine conflicts are both 409
   but want different client handling. *Leaning: one code plus `reason` now; splitting later
   is additive, merging later is not.*
