---
status: building
layer: kernel
description: A scope served by a platform supervisor, its code a facet loaded with no network and an empty env; the fences, and the order a move and a rollback would take.
---

# Scopes as facets: the supervisor

A scope can be served in two layers inside its one Durable Object (broker RFC §6, Track B, #3466).
The **supervisor** is the class the script runs: platform code that takes every call, holds the
alarm and the live-read sockets, and owns no scope data. The **facet** is the scope class itself,
the kernel and the app's modules over the scope's SQLite, loaded through the Worker Loader into an
isolate the supervisor names, with no network and an empty env. The kernel runs in the facet
unchanged.

Both halves are in `@substrat-run/adapter-cloudflare`: `defineScopeSupervisorDO` and
`defineScopeFacet`. Nothing on `main` exports a supervisor as a deployed scope class, so every
scope runs as it did before (`defineScopeDO`, the scope as one object), and that path is untouched
apart from one fence in its constructor (below). Wiring the supervisor into the generated entry and
the uploader is a later step (§7 below). The local suite is
`packages/adapter-cloudflare/scope-facets/`, run by `vitest.scope-facets.config.ts`.

## 1. The two classes

**`defineScopeFacet(modules, bareOps, options)`** is the scope class with `defineScopeDO`'s
arguments, built for a facet. Three things differ from the object form:

- It sets no alarm. A facet cannot (the platform refuses one), so the wake it wants is kept in
  memory and handed back with the reply to the call that wanted it.
- It answers `supervisedCall(method, args)`: it runs one of its own methods and returns
  `{ value, wakeAt, tenant }`, the value and two facts the supervisor needs, which are the earliest
  wake the call asked for and the tenant the scope is provisioned for. A method the supervisor owns
  (`fetch`, `alarm`, the socket handlers and these doors) cannot be reached through it, except
  `alarm` and `liveAdmit`, which the supervisor forwards itself.
- It answers `liveAdmit` and `liveCatchUp`, the two halves of a live read that need the scope's data
  (§3).

**`defineScopeSupervisorDO({ code, app, prearmMs?, limits?, forward? })`** is the class a script
exports in place of the scope class. `code` is the facet bundle as Worker Loader modules (inert
text in the upload, never imported by the script). Every method the scope class exposes over RPC
is forwarded to the facet, so `CloudflareScopeHost` addresses a supervised scope exactly as it
addresses a scope object, and `forward` adds a fixture's or a vertical's own methods to that list.

## 2. The isolate, the network and the env

The supervisor loads the facet with `globalOutbound: null` and `env: {}`. A `fetch` from the facet
is refused by the runtime ("not permitted to access the internet"), and the ambient `env` from
`cloudflare:workers` is empty inside it. What the scope class reads from its env, the release id
and the app slug, reaches it as frozen constants in a generated entry module
(`facetEntrySource`), never as bindings. The Worker Loader caches an isolate's env under its id, so
a value that differs per scope must never be passed that way.

The isolate id is `(release, tenant, app)`. Two tenants never share an isolate. The facet is the
app's code, so the tenant in that id never comes from it alone. The supervisor pins the tenant once,
from the tenant argument of `invoke`, which the platform resolved before the call. It pins it only
when the facet's receipt (the tenant the scope was provisioned for, returned with the reply) names
the same tenant. Until then, and whenever the two disagree, the id carries the object's own id in the
tenant's place (`unbound-<object id>`), which shares with no other scope. A pinned tenant never
moves, whatever the facet claims later.

Once the tenant is pinned, the supervisor restarts the facet under the tenant's id, but only when no
call is inside the facet: no forwarded call, no alarm, no catch-up pass, no plain fetch. Until then
the running facet keeps serving, and a later call restarts it.

## 3. The wake is armed before the write

A facet's write and the alarm that must follow it live in two databases, the facet's and the
supervisor's, so they cannot commit together. The supervisor arms first:

1. Count the call in flight.
2. Arm the alarm for no later than `now + prearmMs` (30 s by default), and `sync()` it to disk.
3. Call the facet.
4. When no call is in flight any more, move the alarm to what the facets' replies asked for, or
   delete it. While another call is still in flight, the alarm may only move earlier.

A reset at any point after step 2 leaves an armed alarm. A call that fails, or that never replied,
leaves the pre-arm standing (`want = now + prearmMs`). The alarm handler re-arms before it forwards,
so an alarm that dies halfway is run again. The cost of the order is an early alarm that finds
nothing due, never a lost one. The suite resets the object with a call in flight and checks that the
alarm is still armed and reaches the facet when it runs.

## 4. Live reads through the supervisor

The supervisor holds the sockets (hibernatable, `acceptWebSocket` with one tag per socket). The
facet decides everything that needs data:

- **Admission.** `liveAdmit({ url, headers })` runs the scope class's own checks: path, upgrade,
  the router's asserted principal, the root read check, expiry. A refusal comes back as a status,
  headers and body. An admission returns the subscription and a **cursor**, the newest outbox id at
  that moment. The supervisor stores both in the socket's attachment.
- **Catch-up.** After every forwarded call, and on the alarm, the supervisor hands the facet every
  socket with its cursor (`liveCatchUp`). The facet runs the same fan-out the scope object runs,
  per socket, from that socket's cursor. It sends through a handle the supervisor passes and returns
  the new cursors. A cursor never passes a row the facet could not decide on yet, so nothing
  committed is skipped. When a page was full the supervisor runs another pass, up to eight, and then
  wants an alarm now.
- **Resume.** A client that opens again with `x-substrat-live-since: <last event id heard>` is
  caught up from that id, as long as it is older than the admission cursor. Rows committed while it
  was away are sent first.

Delivery is at least once, in commit order, and a rolled-back write is never announced: the fan-out
reads the outbox, which holds committed rows only. The sockets survive a facet restart (a rollout),
and in the opt-in probe (`SUBSTRAT_PROBE_HIBERNATION=1`, 15 s idle) they survive an idle eviction
of the facet too.

## 5. The two fences

Neither class may open storage the other one wrote, and each refuses in its constructor, before it
writes anything.

- **Forward fence.** The supervisor refuses an object whose own storage already holds a scope: any
  row in `_substrat_migrations`, `_substrat_tuples`, `_substrat_outbox` or `_substrat_schedule_state`
  (`holdsScopeData`). Every call answers `ScopeFacetFenced`, and nothing is written. A supervisor
  serves fresh scopes only. Pointing it at an existing scope would open an empty facet beside the
  scope's real rows, and the scope would look empty.
- **Rollback fence.** On first use the supervisor writes a marker table, `_substrat_supervisor`
  (`served_since`, and the tenant once known). The scope class as an object (`defineScopeDO`) refuses
  to construct on storage that holds the marker (`ScopeSupervisedFenced`), before its own DDL. A
  rollback that pointed the old class at a supervised scope would otherwise find no scope rows in
  the supervisor's storage, provision an empty scope over them, and hide the facet's data.

The marker is written in the supervisor's storage only, and the forward fence reads scope tables
only, so the two never trip each other.

## 6. Moving and rolling back: the order, not yet run

Neither has been run. No environment serves a scope through the supervisor, and no scope's data
has been moved. This is the order the fences allow, written down so the first run follows it.

**Turning it on, fresh scopes only.**

1. A release whose entry exports the supervisor as the scope class for **new** scopes. Existing
   scopes keep the scope object. Two classes means a new binding and a migration tag adding the
   supervisor class, so the existing class and its storage are untouched.
2. New scopes are created through the supervisor's binding. The forward fence refuses any id that
   already holds a scope, so a mistake in routing fails loudly, never silently empties a scope.
3. Rollback at this stage: route new scopes back to the scope object. Scopes the supervisor already
   served keep their data in their facet and stay on the supervisor, which keeps serving them. The
   rollback fence refuses to open those with the old class. A scope does not move back from a facet
   to the object form without a copy (step 6).

**Moving an existing scope (parked, RFC §6.6, K-69).**

4. A scope's data moves into a facet by a copy, never in place: the facet's SQLite is a separate
   database. The copy runs when the scope wakes (K-69's lazy fleet change), into a supervisor object
   of its own, and is checked per scope (row counts and the newest outbox id) before the route
   moves.
5. The route moves only after the check passes, and the old object is kept, read-only, until the
   move of that wave is accepted. Staged: test tenants, a few customers, then waves.
6. Rollback of a moved scope is the same copy run the other way, into a fresh scope object, and
   then the route moves back. The fences stop both shortcuts: reopening the old id with the
   supervisor (forward fence) and the supervisor's id with the old class (rollback fence).

## 7. What is not built, and what is not measured

- **Wiring.** The generated entry (D-76) does not emit a supervisor, and the uploader does not ship
  a facet bundle. A deployed vertical cannot opt in yet.
- **The other callers.** The control plane, the delivery broker, the scope sweeper and scope work
  reach a scope through the RPC methods the supervisor forwards, which the local suite drives
  through `CloudflareScopeHost`. Each is still to be run against a supervised scope in its own suite.
- **Resuming from a browser.** `vertical-host` hands the scope the client's raw request, so a
  client that can set a header resumes today. A browser cannot set a header on a WebSocket, so a
  browser client resumes only once the live route maps something it can send (a query parameter)
  onto the header, and `@substrat-run/elements` sends it on reconnect.
- **Envelope checks in the supervisor.** The supervisor forwards calls as the scope object takes
  them. Checking the signed envelope (K-58) at the supervisor is a later step.
- **Edge figures.** Everything above was run in local workerd only, since there is no test account
  on the edge for this work. The spikes' edge numbers (`spikes/scope-facet-kernel`: a cold load of
  0.3 to 0.6 s per object, an isolate per object in practice) are not re-measured here. Also not
  measured: memory per facet, a `limits.cpuMs` per call, and whether the bill counts isolate ids or
  isolates.
