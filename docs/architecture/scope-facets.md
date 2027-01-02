---
status: building
layer: kernel
description: A scope served by a platform supervisor, its code a facet loaded with no network and an empty env; the fences, and the order a move and a rollback take.
---

# Scopes as facets: the supervisor

A scope can be served in two layers inside its one Durable Object (broker RFC §6, Track B, #3466).
The **supervisor** is the class the script runs: platform code that takes every call, holds the
alarm and the live-read sockets, and owns no scope data. The **facet** is the scope class itself,
the kernel and the app's modules over the scope's SQLite, loaded through the Worker Loader into an
isolate the supervisor names, with no network and an empty env. The kernel runs in the facet
unchanged.

Both halves are in `@substrat-run/adapter-cloudflare`: `defineScopeSupervisorDO` and
`defineScopeFacet`. A generated entry exports the supervisor when its declaration opts in with
`substrat.entry.scopes` (§6). An app that declares nothing runs every scope
as it did before (`defineScopeDO`, the scope as one object), and that path is untouched apart
from one fence in its constructor (below). The uploader ships a supervised entry only behind `SCOPE_FACETS`, on in TEST and off in production (§7).
The local suites are `packages/adapter-cloudflare/scope-facets/`, run by
`vitest.scope-facets.config.ts`, and Todo's generated entry opted in, `demos/todo/test/workerd/`,
run by `vitest.supervised.config.ts`.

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

**`defineScopeSupervisorDO({ code, app, prearmMs?, limits?, forward?, personProfiles? })`** is the class a script
exports in place of the scope class. `code` is the facet bundle as Worker Loader modules (inert
text in the upload, never imported by the script). Every method the scope class exposes over RPC
is forwarded to the facet, so `CloudflareScopeHost` addresses a supervised scope exactly as it
addresses a scope object, and `forward` adds a fixture's or an app's own methods to that list.

## 2. The isolate, the network and the env

The supervisor loads the facet with `globalOutbound: null` and `env: {}`. A `fetch` from the facet
is refused by the runtime ("not permitted to access the internet"), unless the deployment switches
the facet's network onto the egress gate (below), and the ambient `env` from
`cloudflare:workers` is empty inside it. What the scope class reads from its env, the release id
and the app slug, reaches it as frozen constants in a generated entry module
(`facetEntrySource`), never as bindings. The Worker Loader caches an isolate's env under its id, so
a value that differs per scope must never be passed that way. The platform's switches, and the
facet's only way to reach the platform, come with each call instead (§7).

The facet's network is the platform's egress gate (#3476) when the supervisor's
`SUBSTRAT_FACET_EGRESS` is `gate` and the script binds the gate (`SUBSTRAT_EGRESS_GATE`, with the
version's static props: app, version, declared hosts). Off in every environment (owner decision
2026-12-08). Its `globalOutbound` is then the script's own exit, `SubstratFacetEgress`
(`FacetEgressEntrypoint`, `src/facet-egress.ts`), read by that name alone: the supervisor is built in
the app's own entry, so it takes no option naming another export. The exit's props carry the pinned tenant, read when the
facet loads; a pin changes the isolate id, so the facet reloads with it. The exit writes that tenant
on each call as a claim (`x-substrat-egress-tenant`), replacing any the bundle wrote and writing none
before a pin, and hands the call to the gate. The gate judges with the static props alone and keys
only its rate limit and its log line by the claim, marking the line claimed, and removes it before the
call goes on. The claim is forgeable until the script's isolate runs no app code (broker RFC §6.4):
app code there can call the gate's binding naming any tenant of its own app. So nothing judged or
billed reads it. A script with the switch on that exports no exit leaves the facet with no network.
The exit is the platform's code, not the app's: for a release carrying a scope facet the uploader adds
it beside the platform entry as its own module (`substrat-platform-facet-egress.js`, built from
`facet-egress.ts` by `tools/platform-entry-emit.mts`), and the entry exports it under contracts'
`PLATFORM_FACET_EGRESS_ENTRYPOINT`, standing over any export of that name in the app's own entry. A
release with no scope facet carries none. The uploader writes `SUBSTRAT_FACET_EGRESS=gate` only on a
release carrying a scope facet of an app the control plane's `FACET_EGRESS_APPS` names (`all`, or registry
app IDs), which no environment sets, so no facet has a network today. For such an app the upload is
refused, with nothing uploaded and the serving version unchanged, when this control plane names no gate,
when the version carries no declared outbound hosts or predates them (the gate would then admit any
host the platform does not deny), or when the release carries no facet exit. A routes facet in the same
release reads the same switch. The variable is plain text, so it follows the setting at each upload and
serve, naming an app and taking it out alike: the isolate ids below differ with the switch, so a facet
reloads under the new setting and never keeps the exit it was loaded with. Shown on workerd as uploaded (`control-plane-api/test/platform-entry.workerd.test.ts`),
with the gate as the platform packages it: with the switch on, a facet's call reaches the gate and
never the script's own network, the gate's line names the pinned tenant as claimed where the facet
wrote another, and an undeclared host and an address are refused at the gate with nothing sent; with
the switch unset the facet has no network and the gate hears nothing.

The isolate id is `(release, tenant, app)`. Two tenants never share an isolate. While the egress gate
is on, the id carries the scope's object as well, so each scope has an isolate of its own: an isolate
has one exit, and the exit names one scope as the caller (D-91), so a preview, a fork and a child scope
of the same tenant each call out as themselves. The routes facet's id carries the scope for the same
reason. The facet is the
app's code, so the tenant in that id never comes from it alone. The supervisor pins the tenant once,
from a tenant the platform names in a call it forwards: the tenant a provision's projection writes the
receipt for (`applyJudgedProjectionReply`, or a later `applyProjectionReply`), so a new scope is pinned
before its first invocation and a call to the internet made inside that one already names its tenant at
the egress gate; the tenant argument of `invoke`, which the platform resolved before the call and which
pins a scope provisioned before a provision did; the tenant a move read from the source's own receipt, on the load's
final step (`loadStagedStep`, forwarded like `invoke` by code in the script's own isolate), which the
load held the copy to, so a scope that is idle when it moves is pinned before the route points at the
facet; and the tenant the sweeper's
roster holds, on its pass's schedule read (`dueScheduleGate`), so a scope moved before a move pinned is
pinned by its next pass. It pins it only when the facet's receipt (the tenant the scope was provisioned
for, returned with the reply) names the same tenant. Until then, and whenever the two disagree, the id carries the object's own id in the
tenant's place (`unbound-<object id>`), which shares with no other scope. A pinned tenant never
moves, whatever the facet claims later.

Once the tenant is pinned, the supervisor restarts the facet under the tenant's id, but only when no
call is inside the facet: no forwarded call, no alarm, no catch-up pass, no plain fetch. Until then
the running facet keeps serving, and a later call restarts it.

## 3. The wake is armed before the write

A facet's write and the alarm that must follow it live in two databases, the facet's and the
supervisor's, so they cannot commit together. The supervisor arms first:

1. Count the call in flight.
2. Arm the alarm for no later than `now + prearmMs` (30 s by default), and `sync()` it to disk. An
   alarm already due by then is left as it is: the calls behind the first in that window write no
   alarm. They still wait for `sync()`, which writes nothing: the alarm they found may be one this
   object set and has not made durable yet.
3. Call the facet.
4. Move the alarm earlier if the facet's reply asked for an earlier wake. Only the alarm's own run
   moves it later or deletes it, once it has run the work due, and only when no call is in flight.
   Two exceptions, each only when no other call is in the facet and no wake is wanted. A call that
   finds no scope (the facet answers no tenant: never provisioned, or reaped, whose deletion clears
   the tenant it held) committed nothing a wake is owed for, so it takes back the alarm it wrote
   itself, and never one it found standing: that one costs a single wake that finds nothing and arms
   nothing. A completed deletion (`destroyStorage` returned) leaves nothing to wake, so it drops
   whatever alarm stands; a deletion that fails drops nothing.

A reset at any point after step 2 leaves an armed alarm. A call that fails, or that never replied,
leaves the pre-arm standing (`want = now + prearmMs`). The cost of the order is an early alarm that
finds nothing due, never a lost one. The suite resets the object with a call in flight and checks
that the alarm is still armed and reaches the facet when it runs.

A call that commits nothing skips steps 1, 2 and 4 (`SUPERVISED_READS`: the admission, the lifecycle,
the door states and the other reads a visit makes). It is sent unarmed also to a facet that has just
started. What a start writes before it can answer needs no wake: the spine's tables and columns, made if
missing, and a capture no move holds, dropped. That is schema, never due work.

A call that seldom commits is sent unarmed too, and has the facet ask (`SUPERVISED_ARMING`: the migration
pass, a schedule's gate and the outbox prune, which with reads are all an idle scope's visits make). The
call carries `arm`. The facet awaits it before the call's first write, and the supervisor then does steps 1
and 2, so the order is the same: alarm, `sync()`, commit. A call that finds nothing to write asks for
nothing, writes no alarm and leaves no wake. Where the supervisor cannot arm, the call fails and nothing is
written. The await lets other calls in, so what was read before it is read again.

Three cases are armed by the supervisor as any other call is. Older facet code never says it can ask
(`arms`), so it is sent these calls armed. So is a facet that has not answered since the supervisor started.
And a facet that cannot run an unarmed call answers `cold` and runs nothing, and the call is armed and sent
again.

`scope-facets/alarm-writes.test.ts` holds each listed read to leaving the storage of a facet it starts
unchanged, and a committing visit plus the wake its pre-arm sets to writing, per table, no more rows in the
facet than the same visit writes in the object form (the wake behind it writes none).
`scope-facets/unarmed-calls.test.ts` has a case for each write such a call, or a read, may reach. It resets
the object between the commit and the settle, and checks that the alarm stands and reaches the facet; that nothing is written where the alarm
cannot be armed; and that the call with nothing to write leaves no alarm.

The wake the facet asked for is in the supervisor's memory while the alarm stands at exactly that time, since
the alarm then says it. It is stored when the alarm stands at another time. That keeps its exact time over a
reset, not its safety: an alarm stands either way, and the facet works out its next wake when that one runs.

The alarm handler's first run arms nothing: if the object resets inside it, the runtime runs it
again. A retry (`isRetry`) arms before it forwards, as every run did before. The alarm set inside a
retry survives that retry's own reset, and the runtime runs it as a new alarm whose retries start
over, so a scope that resets inside its alarm again and again is never left to the runtime's cap of
six retries. The suite resets the object inside its alarm eight times in a row and checks that it
still wakes by itself.

A call in flight is covered by the alarm that stood when it began. Should that alarm run before the
call settles, its settle finds no alarm with a call in flight and arms one `prearmMs` out, so a reset
before the call's own settle still wakes what the call committed. The suite runs the alarm mid-call,
resets the object and checks that the facet is woken with no sweeper's visit. An idle pass never
meets the case, and writes no alarm for it.

A pre-arm that stays would otherwise read as the scope's alarm to a pass judging a lost one (K-69):
the supervisor keeps, in memory, the pre-arm it last wrote and the alarm it found then, folds in
the wakes that pre-arm covers, and hands that to the facet as `alarmAt` while the alarm is still
that pre-arm. A reset forgets it, which can hide a lost alarm until the next visit and never
reports one that is not lost.

A sweeper's visit of 11 to 14 calls writes the alarm at most twice: its first call that commits
arms it, and the wake that follows settles it. A visit that finds nothing to write writes it never. The
price is that wake, up to `prearmMs` after the first commit, which may find nothing due.

The scope's other users share the one alarm by the same rule: the earliest due wins, and nobody
moves it later but the alarm's own run, after it has done its work. Facet code never sets the alarm;
it asks for a time through its reply (`wakeAt`).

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

**Signals for reads** (`GET /api/reads`, #4361 row 9, RFC live-client §9) take the same split. The
supervisor holds the signal sockets (tagged `reads`) and the facet runs the reads:

- **Admission.** `readsAdmit` is forwarded like any call. The facet runs the object's checks and
  returns the state to keep with the socket. The supervisor caps the sockets per person.
- **Messages.** A page's `watch`, `unwatch` and `have` go to the facet (`readsMessage`) with the
  socket's state. The facet decides as the object does and returns the frames, the new state and
  any close. Messages and passes run one at a time.
- **Passes.** With `SUBSTRAT_READ_SIGNALS=on`, every reply carries the facet's write mark: an id
  drawn when the facet started and a count of every write since. After a call the supervisor runs a
  pass (`readsPass`) when the mark moved since the last pass began, or when the call carried none:
  a call that failed is unknown, never unchanged. The facet keeps which tables each watch read in
  memory, so a restarted facet judges by the durable write revision, as a woken object does.
- **Refusals.** A fenced supervisor closes its signal sockets with `poll`. A carried scope closes
  them with `again`, so the page opens another through the route.

The shadow count of changes an ask found that no signal announced (`missed`) is the object's alone:
a facet holds no socket to compare with.

## 5. The two fences

Neither class may open storage the other one wrote, and each refuses in its constructor, before it
writes anything.

- **Forward fence.** The supervisor refuses an object whose own storage already holds a scope: any
  row in `_substrat_migrations`, `_substrat_tuples`, `_substrat_outbox` or `_substrat_schedule_state`
  (`holdsScopeData`). Every call answers `ScopeFacetFenced`, and nothing is written. A supervisor
  serves fresh scopes only. Pointing it at an existing scope would open an empty facet beside the
  scope's real rows, and the scope would look empty.
- **Rollback fence.** On first use the supervisor writes a marker table, `_substrat_supervisor`
  (`served_since`, the tenant once known, and the broker environment once confirmed, §7). The scope
  class as an object (`defineScopeDO`) refuses to construct on storage that holds the marker
  (`ScopeSupervisedFenced`), before its own DDL. A
  rollback that pointed the old class at a supervised scope would otherwise find no scope rows in
  the supervisor's storage, provision an empty scope over them, and hide the facet's data.

The marker is written in the supervisor's storage only, and the forward fence reads scope tables
only, so the two never trip each other.

## 6. Moving and rolling back

In TEST a new scope of an app that declares it starts in a facet (`SCOPE_FACETS`, since 16 December); in
production none does. Moving an existing scope's data is switched on in no environment, and none is recorded as
moved in one.
The first run of the order written here (steps 4 to 6, in workerd only,
[spikes/scope-facet-move](../../spikes/scope-facet-move/README.md)) found the copy and the check
sound, the read-only old object nonexistent, and the rollback landing in the scope's own object. The
move below is built in that corrected order, off by default, and shown in local workerd
(`scope-facets/move.test.ts` and `move-load-rollback.test.ts`).

**Turning it on, fresh scopes only.** What is built is the per-app switch: steps 1 to 3. The
generated entry opts in with `substrat.entry.scopes: "supervised"` (`renderEntry`'s `supervisor`,
#3466), off by default; an entry that declares nothing renders byte for byte as before.

1. The entry exports the supervisor as `ScopeDO`, the **same class** the object form exports, bound
   as `SCOPE` with the loader as `SCOPE_LOADER`. Its facet is the provision module's scope class,
   derived when the bundle is built (`renderScopeFacet`) and carried as text (`SCOPE_FACET`, read by
   `scopeFacetCodeFrom`), never imported by the script and never checked in.
2. The class keeps its name, so its storage is the storage the object form wrote. That is what keeps
   both fences live: an app that has scopes and opts in has every call on an existing scope refused
   by the forward fence (`ScopeFacetFenced`), and an app that opts out again has every supervised
   scope refused by the rollback fence (`ScopeSupervisedFenced`). Either mistake fails loudly, and
   neither shows an empty scope. A switch is therefore for an app with no scopes yet, whose every
   scope is fresh. The control plane refuses the first mistake before anything moves (409,
   `object_scopes_left`, no override, `object-scopes-left.ts` in `control-plane-api`): a version that runs every scope in a
   facet is not served onto a script that still holds a scope in the object form, an archived one and
   a kept copy included. It says how many there are and names the way forward: the app declares `"new-supervised"` (below)
   and keeps to it, staff move its installs, and then turn its script to the end form (§7), which takes no push. A version
   of facets alone is never the step after the moves: a moved scope lives under `SupervisedScopeDO`, and that version
   has its supervisor over `ScopeDO`'s storage, so `facet_scopes_need_class` refuses it then, before the turn and after
   it. It is for an app that starts so, and for a new major's own script. A promote, a
   release into an earlier major and an environment's serve ask, and the first two ask again right
   before the upload. Not asked are a new major's fresh script, a script whose own version already runs every
   scope in a facet, and one turned to the end form (§7). A scope the directory places on no script, and a
   script whose scopes cannot all be listed, refuse it as unread. An install that moves to such a script is
   loaded there as a new scope, in a facet. An install that begins on the script in the seconds between the last look
   and the upload is not seen: it is down, answering `ScopeFacetFenced`, and nothing of it is lost.
3. Two classes in one app, the supervisor beside the object form, need a record per scope of which
   class serves it, read by every caller that addresses a scope: a route chosen by anything else (a
   time, a list) that sent an existing scope to the new class would open that class's own empty
   storage, where neither fence can see the scope's rows, and the scope would look empty. The record
   and the move below are built (`scope-facet-move.ts`), the move switched off.

**Turning it on, an app that has scopes.** `substrat.entry.scopes: "new-supervised"` runs both classes.
The entry keeps `ScopeDO` as the object form, unchanged, so every scope the app holds is served as
before, and exports the supervisor beside it as `SupervisedScopeDO`. The CLI adds its binding
(`SCOPE_SUPERVISED`) and its class to the deploy config from that one declaration, and refuses an app
that declares a store under either name itself; the release carries both as the app's own, so a push, a
promote, a preview and the record of the serving script read them as any other store's. A scope the
deployment does not hold starts in the facet, at its first provision or load: the object form's object
is sealed and recorded while it is still empty, as a move would leave it, and a scope with rows stays
(`newScopes: 'supervised'` on the scope host). A release that runs the object form alone (the
declaration taken back) refuses a scope started this way, as one routed before the move, and a
rollback (below) gives it its rows in the object form. It is behind the same switches as the first
spelling, for the apps the control plane's `SCOPE_FACETS` opens (§7).

**The studio's default for a new app.** Where the builder's `STUDIO_SUPERVISED_SCOPES` is on beside its
`SCOPE_FACETS` (`scope-facets-switch.ts`), the studio writes
`scopes: "new-supervised"` into a new app's entry declaration (`declareProjectEntry`'s
`supervisedScopes`), with the app's slug as `substrat.slug` when the project declares none, since a
supervised entry names its facet's isolate by the app; a deployed supervisor reads the app the platform
binds first. The studio writes the declaration once, so an app it declared before the switch keeps its
scopes as objects, and the source says what runs: `substrat entry --check` and the build hold the entry
to it as to any other. `SCOPE_FACETS` alone only lets that builder build such a release, so the default
holds only where the environment can push one, and only where it is chosen: in TEST. Production's builder
may build a supervised release for a pilot app with the default left off (owner decision 2026-12-21). A project from `npm create substrat` declares
nothing, since it may be pushed to a plane without the switch.

**Moving an existing scope (RFC §6.6, K-69), switched off.** A facet's executor retries, first attempts and
freshness checks run from its supervisor's alarm, as the object form's run from its own: the supervisor
forwards `SUBSTRAT_EXECUTOR_FIRST_DUE` with its other switches, and the facet's alarm asks the sweeper the
supervisor reaches to run them (`ScopeAlarmWork`), which says what it took, so the sweeper's net can leave
a facet scope as it leaves an object (scheduler.md §3.3). A facet takes any of it only behind
`SUBSTRAT_EXECUTOR_FIRST_DUE`: with that off, its retries and checks stay the pass's whatever the cadence
switch says. Its own store holds it as the object form's does (a copy, a store carried away, a reaped one);
the served note is the object form's alone, and the sweeper keeps its roster and lifecycle gates. A move carries the alarm's record both ways, a
first attempt it holds among it, and the side that serves makes it once.

Two things had to hold before any scope moves into a facet in production, and both are built:

- **The supervisor's alarm writes are bounded** (#5479). It used to set its alarm before every call it
  forwarded and settle it after, two alarm writes a call. Now a call arms only when no alarm is due within the
  pre-arm, one that writes nothing arms nothing, and only the alarm's own run moves it later (§3). A sweeper's
  visit writes it at most twice, whatever the number of its calls, and calls that follow one another inside
  one pre-arm share the one write. Held by `scope-facets/alarm-writes.test.ts` and the budget in
  `scope-facets/first-due.test.ts`.
- **A move pins the supervisor's tenant.** The last step of a move's load names the tenant the move read from
  the source's own receipt, and the supervisor pins it there, before the route points at the facet, only when
  the facet's receipt agrees (§2). So a scope that is idle when it moves runs its purges, schedules, retries and
  first attempts with nobody calling it. One moved before this was built is pinned by the sweeper's next pass.
  Held by `scope-facets/move-pins-tenant.test.ts`.

What neither says: this repository records no move run on the edge, and the switch that lets one run is set in
no environment.

In an app that runs both classes the
supervisor is exported under a class name of its own beside the object form, so a scope id names
one object in each and the supervisor's own storage starts empty. One function runs a move both ways
(`copyAndSeal` in `scope-facet-move.ts`), under the scope's **transition claim**: one move or rollback
at a time, claimed in the object form's object before the copy and released once the route is
written, a lease renewed before each attempt. A forward move claims only while the record names the
object form, a rollback only while it names the supervisor, so a side that serves nothing (a sealed
source, or the object a rollback has restored and not yet routed to) is never copied over one that
serves. Each new claim takes the next **fencing token** the object form issues, and a renewal keeps
its own. The load, the tombstone and the route each carry it, and each is refused, with nothing
written, under a token lower than the last the object form issued or than the highest a load or
tombstone has been admitted under in that object (kept in its key-value storage): an attempt paused
past its lease, whose claim was taken over by a later move or rollback, cannot load over a side that
later claim wrote, seal one, or move the route:

4. **Copy** by the platform's paged copy with a capture (#2450), from the source into the other
   class's object under the same scope id: the pages staged, then the change batches until the final
   one, then the load. A write that lands while the pages are read is caught by the capture. The load
   is fenced on the target's load marker read before the attempt began, so a second move of the same
   scope running at once (the platform's beside the scope's own wake) cannot replace a target the
   first has loaded, sealed and served since; refused, it starts again and finds the source sealed.
   A sealed source refuses the move's capture (`refuseSealed`), at the first page and at every later
   page and change batch, and the capture ends with the refusal, so its tombstone is never staged (a
   carry's or a fork's capture still reads the tombstone, which is how they answer that the scope
   was already carried, #1722); the source is read again
   after the final batch as well. A source sealed since the attempt read it (another move or a carry
   finished first) is not loaded, and the next attempt finds the seal.
   The scope's type and parent (K-64) are store-local, so no dump carries them: the move fixes them on
   the empty target from the source's before its load.
   The scope's **attachment text** (#1575) is in no dump either, since it is extracted from bytes a
   dump does not carry. A restore or a fork queues extraction again for every attachment its load brings
   back (`reconcileAttachmentText`); a move's load does not (`carriesAttachmentText`), because a move is
   the same scope beside the same bytes. A move that follows its source takes the text rows into the load
   once its rows are in, before the rounds (`exportAttachmentTextPage`, `takeLoadedAttachmentText`), each
   row under the rowid the source holds it by and each page a boundary like a load step. The capture logs the
   text table beside the dumped ones, so each round carries the text written, changed or deleted since its
   page was read, by rowid (`ScopeDumpChanges.attachmentText`), and the window reads no text at all. A round
   takes every text row it carries or is refused whole, and the move copies again: one batch reads the log in
   one turn, ordered by table, with the attachments ahead of the text, so a text row without its attachment at
   the target is one the copy lost (a load's own text pages skip such a row, rightly). A body that differs
   after the census but has the same length is caught by nothing, as for ordinary rows. A capture that does not
   follow serves no text, so its logged text rows are only marked served, and its cut keeps no text body. The
   first page is taken before the boundary after the rows, so a copy continued from any later one knows it
   follows the text by its progress. A source that does not say it logs the text (`followed` on its page), a
   target whose load does not say it takes it (`takesText`), and the frozen load, carry it as before: after the
   load, in pages read after the final batch (`takeAttachmentTextPage`), the target held to the load from page
   to page. A text write on the source moves its revision, so one after the read is a write after the batch
   (5, 6). Until this was built a
   move's load queued a run per attachment, which the check refused, and an attempt that copied again
   loaded over the `pending` rows the first left and passed, with no run behind them; the backfill's
   second walk (`ATTACHMENT_TEXT_BACKFILL_WALK`) queues such a row again on a scope's next job pass.
5. **Check** row counts per table (what a dump moves), the newest outbox id, the scope's type
   and parent, and its attachment text per status with the bytes indexed, on both sides (`moveCheck`). A move
   that followed the text compares that census at the drained round, beside the counts
   (`attachmentTextCensus`), since it reads every body's pages, and its window's check leaves it out
   (`textCensus: false`). A mismatch read at another revision than the final batch's is a write after the
   batch, and the move copies again; any other mismatch fails the move, the source untouched. Two
   things the check also compares move no revision: a mark as a copy, and the lifecycle the platform
   delivered (D-88, `lifecycleKey`). The dump carries the lifecycle, but a delivery is bookkeeping, so one
   after the final batch reaches no later batch: a difference in either copies again.
   Then the scope's unfinished work, which is in key-value storage and so in no dump: what the control
   plane last told it about delivery, its broker handoff's marks and next retry, and the wakes it armed
   (`takeScopeWorkState`). The target replaces whatever an earlier stay left it, and arms a wake. It
   goes before the seal, so a run that stops after the seal leaves a facet that knows what it owes.
6. **Tombstone the source, fenced**, before anything routes: `wipeCarried` on the copy's load stamp
   and the final batch's write revision, and on the copy mark and the lifecycle the check read (so a
   delivery between the check and the seal refuses it too, and the move copies again), with a `to`
   naming the class (`scope-class:supervised`), never
   a script. A write that landed after the final batch moves the revision, the wipe is refused and
   the source keeps that write as a kept copy: its marker is released and the move starts again at 4,
   whose load replaces what the target holds. Nothing routes to the target until a wipe succeeds.
7. **Move the route**: the per-scope record of the class, written in the object form's own object,
   in its key-value storage (the runtime's `_cf_KV`, which no load drops and no dump or module
   statement reaches). The record moves to `supervised` only once the object is a move's sealed
   tombstone, and back only once it holds rows again. Until the record is written, the tombstone
   answers for it. From the wipe until the route moves, a request that still reaches the old object
   is refused ("routed before the move"), never taken. Recording the move closes the live-read sockets
   the old object holds, whichever path moved it, so their clients reconnect through the route.

A host given the supervisor class (`supervisedScope` on `CloudflareScopeHost`) makes every call where
the record says the scope is served, so a route never outlives a move or a rollback. The object asked
reads the record and runs the method in the same request (`serveCall`), so a scope the object form
serves costs no more requests than in an app that runs one class. A scope a facet serves costs one
request to the old object per isolate, not per call: the isolate remembers it and asks the supervisor
first. That memory is a hint, never the answer. It holds the fencing token the route moved under, which
the record keeps, and the facet runs the call only while that is the last token a move or a rollback was
admitted under there. A rollback's seal and a later move's load each raise it, in the same transaction,
so a facet that is sealed, or loaded and not yet routed to, refuses the call before it runs, and the
caller goes back to the record. The delivery broker (as an object and behind its supervisor),
its relay and the lake writer address a scope the same way (`servingScopeStub`), wherever the script
binds the supervisor class as `SCOPE_SUPERVISED`. The host runs a move (`moveScopeIntoFacetLocal`) or a rollback
(`rollbackScopeFromFacetLocal`) itself, with its orphan-attachment fence (#2314) before each load. A
rollback's seal is written in the facet, not where its claim is issued, so a rollback shows its claim's token to
the facet before anything else (`fenceRollback`), as an erasure and a deletion do before they wipe a copy left
in the object form: the facet answers that it is sealed toward the object form already, or admits the token, and
from then on refuses a tombstone under a lower one. The facet's tombstone names the load it hands the scope to
(`CarriedAway.loaded`), and the route moves back only to a whole store holding that load: never to a tombstone or
an empty object (`no-rows`), a copy still loading (`loading`) or another load (`other-load`), each refusal saying
in words what state the scope is left in (`ROUTE_BACK_STATE`). The platform's call answers such a refusal `conflict` with the reason `facet_route_refused` (a superseded one stays a plain refusal), and the scope's move state shows it to staff, read live while the facet is sealed toward the object form and the route has not moved back (`routeBack`). A route the scope's own wake moves (a move on its wake, a seal finished before its record, a rollback's route moved back after its seal) is seen in that state read, not in the admin log: the object form keeps the last one (`lastWakeRoute`: to which class, when, by the wake), and a move or rollback by the platform's call, which the admin log records, clears it. The read leaves it out where it is not known, as from an older adapter, so its absence never says that no wake moved the route. A stage left beside the load is dropped. A tombstone
written before it names no load, so there the whole store is the only check, as it was.

**A scope's data at every other door.** A move between two scripts, a restore, an export, a snapshot, a safety
copy and a preview reach a scope through the same host calls, so each reads and writes the class the record
names, and the object beside a facet stays sealed (`scope-facets/data-doors.test.ts`). A move between scripts
lands where the target serves the scope: its facet where the record there says so, and otherwise the object, or a
new facet under `new-supervised`. The record outlives every load, so a target that keeps the scope in a facet while
it runs a version without the supervisor class is refused (409) before anything is loaded: serve a version with the
class there, then move. The two kinds of move never finish over each other: a store held for a move between scripts
finishes no class move and takes no class move's tombstone, and one the scope has left is not rolled back: a
rollback by wakes registered there stops at its first try while the facet holds that copy, and the scope's move state says why. The same holds for
a store a move between scripts has loaded and not yet opened: no class move takes it until the scope is served there. Nor is a rollback by
wakes asked for before the scope left run on the scope that came back: it stops, and is asked for again. While a script
keeps a scope in a facet and serves a version without the supervisor class, staff can neither look at nor let go of
a copy the scope left there; the refusal says to serve a version with the class there first.

**A move started by the scope's own wake** (K-69: register once, perform when the scope wakes). The
platform registers a move on one scope (`requestFacetMoveLocal`), which arms its alarm. The object
form's alarm runs the move first, before its other work, with its own pages, capture and fenced wipe
in place and the supervisor's object as the target. A move that does not finish leaves the scope
where it was, whole, records why and how often it tried (`facetMoveState`), and tries again after a
backoff. The wake's transition claim is leased for the wake's own bound (`facetMoveWakeLeaseMs`: its budget,
the longest call hold and one step, 90 s by default), not the fifteen minutes a rollback's single request may
copy for: a wake reset in the middle of its copy (a deploy resets every object) never releases its claim, and
until the lease lapses every later wake is refused it. A move's one point of no return is its seal, the fenced
tombstone on the object form, and a withdrawal is decided against it in one step the seal's own write cannot
interleave with. Before the seal the withdrawal wins, with the move under way or past its lease: it takes the
move's claim with the next token, so that run's load, tombstone and route are refused, and the run writes its
registration only while it still holds the claim and the registration it started from, checked in the write's
own transaction, so it neither writes a withdrawn move back nor arms a retry. From the seal on a withdrawal is
refused `sealed`: the move finishes, and a rollback is the way back. That holds while the sealed move is
still registered; once it has finished, its registration is gone and a withdrawal answers
`withdrawn: false` with the class `supervised`. Shown in local workerd
(`move-wake-reset.test.ts`, `move-withdraw-seal.test.ts`). A move does not try for ever. A scope whose move would need more than the object limit (1.8 times
its database size: the stage beside the loaded copy and its indexes) is refused when asked (`too-large`), and
stopped by its wake if it grew past the limit since. A move that failed `FACET_MOVE_MAX_COPIED_TRIES` (3) tries
that copied stops by itself. A try that failed before its first page (the facet did not answer, another
transition held the scope) costs almost nothing, and is not counted. A stopped move (`stopped` on the
registration: the reason, the scope's rows and size, and what a person can do) keeps the scope whole in its
own object, with no copy left in the facet. No wake tries it again until a person asks again, which starts
the count afresh, or withdraws it. A busy scope that never seals is the usual case: ask again in a quiet
hour. The progress of a wave shows it as `stopped`. A script built on an older adapter that runs moves does not
know `stopped`: on the scope's next alarm of any kind (the alarm is shared) it tries the move again, on its old
backoff and without this bound, and a request there arms it again too. So the rule is: withdraw a stopped move
before promoting a version built on an older adapter. Moves are off unless the switch is on, so this concerns
only an app the platform moves scopes for. Shown in local workerd (`move-try-bound.test.ts`). A paused copy
that gets no further is a failed try too. Each page boundary writes `progressAt` on the registration, and a wake
that finds its paused copy unchanged for `FACET_MOVE_STALL_MS` (15 minutes, ten times the wake's 90 s lease) ends
the copy, wipes what the facet holds and backs off. The clock runs only while a copy is paused, never during a
backoff. A record from before the clock starts it at the first wake that reads it. A second stall in a row stops the
move (`tries`, its detail saying so). Each stop writes one `facet-move-stopped` error line with the reason, the
scope's size, the tries and the last error, never a row. A wake after the stop writes nothing. And a registered move
that no alarm covers is armed by the next call into the object (`migrate`), so a lost alarm delays a move but does
not strand it. With the switch off a call arms nothing, as the wake would run nothing; the registration stays, and the
first call after the switch is on again arms it. Shown in local workerd (`move-stall.test.ts`). The alarm is shared (live expiry, the scope's wake, a handoff retry), so a wake before the
backoff's deadline (its last try plus the backoff its attempts earned) copies nothing: it arms for the
deadline and the alarm's ordinary work runs. A move whose run stopped after its seal and before its
record is finished by the next wake: under a fresh claim it writes the record, settles the owed move
and closes the live reads held here. Meanwhile the route reads the seal, and a rollback may claim
the scope, since a claim judges a rollback by what the route reads (the record or a move's seal),
not by the record alone. A rollback admitted that way writes the record first, as the wake would:
its own load into the object replaces the seal there, and the record is what keeps the route on the
facet until the rollback moves it back itself. An object a facet serves does no alarm work of its own. Inert unless
`SUBSTRAT_SCOPE_FACET_MOVE=on` with the supervisor class bound as `SCOPE_SUPERVISED`;
neither is set anywhere, and an object form with no supervisor class bound runs its alarm as before.

**A rollback run by the scope's own wakes.** A rollback that does not fit one platform call is registered on
the moved scope instead (`requestFacetRollbackLocal`), as a key-value record in its object form
(`FACET_ROLLBACK_REQUEST_KEY`: when it was asked, the move it undoes, its tries, its last error, its stop), and
run by that object's wakes as a move is: each wake copies from the facet into the object form for its budget,
pauses at a boundary and records how far it came (`FACET_ROLLBACK_KEY`), and the next continues; the facet's
seal and the route back end it, and the route back drops the record. The claim a wake takes is marked as a
wake's. The rollback's seal is the facet's tombstone, in another object than the claim, so every new holder of
the claim (a wake, the platform's call, a withdrawal, an erasure or a deletion) first asks the facet
(`fenceRollback`), which answers in one step that it is sealed toward the object form already, or admits the
holder's token, after which a tombstone under a lower one is refused. A withdrawal
(`withdrawFacetRollbackLocal`) and an erasure or a deletion take the scope from a wake at once with the next
token, rather than wait out its lease. Before the seal a withdrawal wipes the copy in the object form and drops
the record, and an erasure or a deletion wipes the copy and keeps the record, so the next wake copies from the
start. From the seal on a withdrawal is refused `sealed`, and an erasure or a deletion moves the route back to
the copy, which is the scope, before it runs. A wake never pauses while it holds the scope's calls. A try that
fails waits out the move's backoff, and after `FACET_MOVE_MAX_COPIED_TRIES` failed tries that copied the
rollback stops by itself (`stopped` on the record, whose detail says the facet serves the scope, whole). The platform's single rollback call is refused while one is
registered, and fences the facet when it claims. The record names the move it undoes (the class record's `since`
and `under`): one whose move is no longer routed, and one found while the object form serves the scope again,
is dropped by the next wake. A script built on an older adapter never reads the record, so the rollback does not
run there and the facet goes on serving the scope; withdraw a registered rollback before promoting such a
version. No wake runs the rollback without the supervisor class bound. Staff register, read and withdraw one
through the app's door (below). Shown in local workerd (`rollback-wakes.test.ts`).

**The facet a rollback leaves.** It is a tombstone without the app's tables, and what its alarm was armed for went to the object
form before the seal. So its next wake drops those records (the due alarm, the scope's wake, the alarm's prune, the
handoff's retry, whose marks stay) and arms nothing, in a facet rolled back before this was so as well. A store whose
migration failed is no tombstone, and keeps asking every quarter of an hour (`emptied-facet-wakes.test.ts`).

**A write while a rollback by wakes runs.** The facet serves the scope through every wake, so a write lands
there and the copy's capture carries it: into a later page, or into a round of changes. The seal is fenced on the
revision the last round read, so a write past that refuses the seal and is copied first. During the hold at the
seal a write waits at the supervisor's door and then runs in the object form. Each wake fences the facet under a
new token, so a remembered route is refused once a wake and asked again. A call whose second ask waited at that
door while the rollback sealed the facet is not run on the tombstone: the facet answers that it moved, and the
call is refused `unavailable`, with nothing run, for its caller to send again. So a write answered as
taken is kept, once, and one refused wrote nothing. Shown in local workerd (`rollback-wakes.test.ts`, writes one after another from the
request to the route back; `fallback-fence.test.ts`, the seal between the second ask and the facet).

**The platform's reach on a deployed app.** The uploader writes `SUBSTRAT_SCOPE_FACET_MOVE=on` only on a
script that ships the facet and binds the supervisor class beside the object form, and only for an app
the control plane's `SCOPE_FACET_MOVE_APPS` names (`all`, or registry app ids; unset in every
environment). It is plain text, so it follows the setting at each upload and serve. Staff reach one
scope through the app's door: `POST /tenants/:t/scopes/:s/facet-move` registers a move (the scope's
`requestFacetMove`), `GET` reads where it stands (the class, the registration, and for a move under way its
`progress`: the phase, `waiting`, `copying`, `loading`, `checking` or `sealed`, whether a wake runs it now, a
rollback holds the scope or it is between wakes, the try and the copy within it, the pages, change batches and
load steps this copy did, when it last read the scope and when the scope last emitted an event; read from what
the move and the scope keep anyway, so the read writes nothing and no step of the move writes more for it. No
total is kept, and the load's steps leave no time. Module SQL can write without an event, so a recent event is a
sign of writing and its silence no proof of quiet. A phase the reader does not know reads `unknown` and a
progress of another shape is left out, since every rollback reads the state first), `POST …/facet-move/withdraw` withdraws one before its
seal, a move under way included (`withdrawFacetMove`; refused `sealed` from the seal on, since that move
finishes and a rollback is the way back, and `withdrawn: false` once it has finished, and `in-flight` while a rollback holds the scope's transition claim,
or a move holds it with nothing registered to withdraw), `POST …/facet-rollback` rolls a moved scope back while the
request waits, and `POST …/facet-rollback/request` registers the same rollback for the scope's own wakes to run
(above), for a scope too large for one call. That one is read as `rollback` in the same `GET` (its registration, and
its `progress` as a move's reads, without the two times, which the facet holds), beside the scope in
`GET /facet-moves/progress`, and withdrawn by `POST …/facet-rollback/withdraw` before the facet's seal (409 `sealed`
after it, `held` while another transition holds the scope). Asked twice it is one rollback, answered as it stands. Both
of its doors read the state first. A version of the app built before them names no `rollback` there, and is refused (409
`rollback-by-wakes-unsupported`) and not asked; the app's door gives them paths of their own
(`/internal/facet-rollback/request`, `/withdraw`), never a flag on the rollback that runs in the call, which an older
version would ignore and run. Only registering a move is refused for an app the setting does not name, before the app is asked;
reading, withdrawing and rolling back are not, so what was registered or moved can always be seen, stopped
and undone, also after the app is taken out of the setting, the natural way to stop. Registering is also
refused (409) while a release of a version without the supervisor class goes into the earlier major the
scope lives on: that release holds the major from before its judgement until its record is written, and
it is refused in turn, with nothing uploaded, while a scope of that major is being registered. A rollback needs only
the supervisor class on the script, which the bundle declares and a version serving scopes in facets keeps
(a version without it is refused while they live there, or while a copy a move left there is not wiped; otherwise
it is served with the class still exported, as a stub that answers no call. A version on an adapter from before `keptCopy` cannot say whether a copy is left, which
refuses too, so the app first serves one that can), never `SUBSTRAT_SCOPE_FACET_MOVE`: neither the
rollback nor the wakes that finish one read the switch, so one still runs after the app was served or
re-pushed without it. A registration left on a scope is inert once the switch is gone, and a withdrawal
clears it. A rollback first reads the scope's class: one its object still serves is not asked and leaves no
admin-log row, and answers 409 `not-moved`, or `move-registered` while a registration is held. A rollback by wakes
asked while a move has not finished is refused the same way, and one asked between the move's seal and its record is
answered `not-moved` by the scope itself.
Each write is in the admin log twice (`requestScopeFacetMove`, `withdrawScopeFacetMove`,
`rollBackScopeFacet`, `requestScopeFacetRollback`, `withdrawScopeFacetRollback`): an `asked` row before the app is reached, whose failed write stops the call, then
the scope's own answer, or `failed`/`failed-<status>` when the call threw, since a refusal or a timeout
does not prove nothing changed. An `asked` row with no answer after it is a call whose outcome was not
written; the applied answer still reaches the caller. Each call is bounded, so a stalled deployment
answers 504 rather than holding the request: the read, the requests and the withdrawals at
`AUDITED_CALL_DEADLINE_MS` (60 s), the rollback at `FACET_ROLLBACK_DEADLINE_MS` (15 minutes, the
transition lease), since its copy runs inside the call and is as large as the move in was; one that does not fit is the scope's own
wakes' to run. The door's answers are held to one vocabulary,
`scope-facet-move.ts` in `@substrat-run/contracts`.

**Trying it.** `examples/facet-move` is a small app to try a move, a rollback and a refused promote with in
TEST before a real app is moved. Its `RUNBOOK.md` gives the steps, and says which of them local workerd has
shown (`packages/adapter-cloudflare/facet-move-fixture/`) and which only TEST can. Nobody has run it there yet.

**Waves.** `POST /facet-moves { vertical, tenantIds, action }` asks the same of one app's active primary
scopes in up to 20 named tenants (a preview or a fork is never moved): `request` registers each move,
`withdraw` withdraws each one before its seal (a scope past it answers `sealed`, and moves; one moved already answers `withdrawn: false`), `rollback` rolls each moved scope back. A rollback wave
reads each scope's class first and asks only those a facet serves: one its object still serves answers
`not-moved` (or `move-registered` while a registration is still held, which a withdraw clears) and is
neither asked nor logged. Each scope asked goes through the per-scope step above, so each leaves its
own admin-log rows, and one scope's failure (its deployment unresolved, `failed`) stays in its own
entry; the answer lists every
scope's outcome and counts them. A wave over 100 scopes is refused before any is asked, so a wave is
split by tenants. Nothing records a wave: a wave is the tenants named, so pausing one is withdrawing
the same tenants, and stopping one is withdrawing them and rolling back what moved. `GET
/facet-moves/progress?vertical&tenantId…` reads a page of at most 50 of those scopes, each from its
deployment, as `object`, `registered`, `retrying` (a wake tried and the move did not finish),
`supervised` or `unreachable` (its deployment unresolved or not answering), with counts and a cursor: progress is asked for, never kept by a pass
over the fleet.

**Rollback** is the same order the other way: copy from the supervisor into **the scope's own
object-form object** (the only one its id names: its tombstone, which the load replaces), check,
tombstone the facet's copy fenced (`scope-class:object`), then move the route back. The supervisor
closes its live-read sockets once its facet is sealed, so their clients reconnect through the route. The record holds
the route on the facet until the facet is sealed, so the old object's restored rows take no request
before then. The fences still stop both shortcuts: reopening the scope with the supervisor's class
over the object form's storage (forward fence) and the object form over a supervisor's (rollback
fence).

**Cost.** A scope in such an app is billed for two objects, and the directory records both: the app names
both at `/internal/scope-object-id`, and a scope recorded while its app ran one class is asked again
once a billed day holds an object of the second that no scope is recorded for.

**A scope too large for one wake.** A wake copies for `FACET_MOVE_WAKE_BUDGET_MS` (20 s of wall time:
what binds is the 30 s of CPU an uploaded app script's alarm has by default, not the alarm's fifteen
minutes, and a wake killed at that limit would never reach its pause) and then pauses at the next page boundary
(`FacetMovePaused`): the registration keeps the copy id, the stage id, the cursor and the target's
marker, the source keeps its capture open and the facet its stage, and the alarm is armed at once. The
next wake continues from the cursor under a fresh claim, whose token the load and the seal carry. A
pause is not a failure, so it earns no backoff. A wake that comes after the capture has idled out (one
copy lease) is refused at its next page or batch, discards the stage, and copies again from the start in
the same wake. A withdrawal ends the capture and discards the stage, which would otherwise refuse another
copy's stage until it aged out.

The last stage pauses the same way, so none of it has to fit in the wake that read the last page: after
the last page, after each change batch, once the drain has settled (the load next) and once the load has
committed (the check, the scope's unfinished work and the seal next). Each boundary is recorded in the
registration before the budget is asked, not only at a pause, so a wake evicted between two steps leaves
the next one the copy to continue rather than a capture and a stage nobody holds (the stage would refuse
every other copy for hours). A run evicted after a step and before its record leaves the target one step
further on than the record: the continuation finds a stage step it had not recorded (`staged: false`),
a stage or capture gone, or a target that is no longer the load it recorded, and copies again from the
start in the same wake. It never skips what the target holds, since a change batch asked again is served
afresh, and skipping it would drop the writes in it. Shown per eviction point in local workerd
(`move.test.ts`), with writes landing during the copy and between the wakes.

**A busy scope.** The capture ends with the final batch, so a write that lands between it and the seal
(across the load, the check and, when the budget pauses them, the wakes between) moves the source's
revision: the check or the fenced tombstone refuses, and the copy starts again from the first page. A
copy again pauses like any copy, so a scope written that often would be copied for ever with nothing to
read. One registered try copies again at most `FACET_MOVE_MAX_RESTARTS` (3) times, counted in the
registration's copy progress across its pauses, and then fails: the scope stays where it was, whole, and
the progress read (`GET /facet-moves/progress`, or the scope's `GET …/facet-move`) shows it `retrying`
with its attempts and `lastError` "the scope was copied again from the start 3 times and did not seal (a
write landed after the final batch …); the source still serves it, whole". The wake tries again after the
failure's backoff (5 s, 30 s, 2 min, 10 min, then hourly), each try a full copy, until it seals, the move
is withdrawn, or it has failed three tries that copied and stops by itself (`stopped`, above).

So each attempt **holds the scope's calls at the source's door** through its window: a move following rounds
(below) from its first attempt, from the round that caught up to the seal, and the frozen load from a try's first
copy again, from its last page to its seal (`FACET_MOVE_CALL_HOLD_MS`, 2 s; a source admits at most
`FACET_MOVE_CALL_HOLD_MAX_MS`, 10 s). The door is the object form's `serveCall` and `serveSigned`, which
every call the app's route sends passes (`servingScopeStub`): a call that arrives waits there, once, and is
never refused for it. The hold counts only once the calls already inside have answered, and it ends at the
seal, at any other end of the attempt, or at its bound, which the source keeps with a timer of its own, so a
run that stops holding it (evicted, its request lost) delays no call longer. A held call then runs where the
scope is served: on the source if it did not seal, and in the facet if it did, since the source's tombstone
answers "moved" at the door before anything runs. While the hold lasts the copy does not pause at a
boundary, since a pause would end it; that runs a wake past its budget by at most the bound. The hold is a
way to seal, never what keeps a write: the seal is still fenced on the final batch's revision, so a write
that reaches the source past the door (a caller addressing the object form directly) or after the bound
still makes the attempt copy again. A seal that outlasts the bound meets the released writes. The first time,
the attempt copies again; the second time in one try, the move stops at once (`FacetMoveWindowOverrun`, its
reason `tries`), with both numbers in its detail: how long the last steps took and the bound they outlasted. A
window that long once will be that long again, so copying again would only hold the calls again for nothing.
The count is kept in the copy's progress (`overruns`), so a copy paused and continued within the try keeps
it, and a new try starts at zero. A write the hold did not cover before its bound (one past the door) copies again
as before and counts no overrun. The source stays whole and serving as before. Shown in local workerd
(`move-rounds.test.ts`, `move-try-bound.test.ts`, `busy-move.test.ts`). A reset of the source's
isolate ends the hold and the calls it held, which fail for their callers and ran nowhere. The platform's own
move holds the same way. So does a rollback, whose source is the facet: the same hold and bound
(`CallDoor`), on the supervisor's `serveCall` and `serveSigned`, which the route's calls to a moved scope
pass (under a moved hint, and without one: the object form answers "moved" and the call is made at the
supervisor's door, once, before the direct call that remains for a second "moved"). The move's own calls are
made by name, past the door. A rollback moves the route back before it ends the hold (`afterSeal`), since until
the record moves the object form still sends a call to the facet, which is sealed now and would refuse it; a
held call then runs in the object form. A call the bound lets in before the route is back is not sent to the
sealed facet. The supervisor answers it "moved", and the route asks the object form a second time
(`routeBack`, on `serveCall` and `serveSigned` alike): there, finding the facet sealed toward its copy and the
record still naming the facet, the object form finishes the route back as the scope's next wake would
(`routeSealedRollback`, the same function: its own transition claim, the seal checked, the route fenced and only to
the load the seal names), or waits once for the run holding the claim to move it, at most
`FACET_ROUTE_BACK_WAIT_MS` (500 ms), and serves the call only once the route is back. A call that waited that long is refused
as unavailable, to be sent again; one whose route back is refused is refused as a conflict, as it waits for
the rollback to land again. Either way it says so, and ran nowhere. Only that second ask does any
of this, so a call to a moved scope that is not mid-rollback pays nothing for it
(`rollback-route-on-call.test.ts`, `busy-rollback.test.ts`). The scope's alarm is not a call, but it writes
nothing under a hold either (decision (a), `CallDoor.unlessHeld`), on both sides. An alarm that fires while a hold
stands runs nothing and re-arms for the hold's end at the latest. One already running when a hold begins is waited
for, as a call inside is, and a hold it outlasts answers that it did not hold. One exception: erasures a load left owing still run under a hold, since the alarm is their only retry. Every move entry on the source runs them first, so they can be owed under a hold only if a load lands mid-move; their writes move the revision and end every capture, so the copy starts again from the scope as erased (`busy-move.test.ts`). Under a rollback's hold the supervisor
does not forward the facet's alarm, and keeps the facet's due wake for the hold's end. A schedule's sweep reaches the
scope through the host, so it waits at the door like any call. The fence still refuses a write that lands past them
(`move-rounds.test.ts`). An erasure or a deletion sent to a
moved scope is made past the supervisor's door too (it reaches the object form's copy first). Shown in local
workerd (`busy-move.test.ts`): a scope written through the route before every seal seals on its second
attempt and does not without the hold; the bound; the run that holds evicted after every step of its last
stage, its next wake finishing and a rollback after; and the source reset with a write held. And for the way
back (`busy-rollback.test.ts`), through the host's own rollback, a write with a moved hint and one without:
the second attempt seals, the route is back before the hold ends, and the held write runs once, in the object
form; and a hold the rollback never releases lets a held write in no sooner than its bound.

**A copy left in the facet.** A load lands in the facet before the check and the seal, so a move that
stops after it (paused at `loaded` and withdrawn, given up, or failed on the platform's own path) left a
whole second copy of the scope's rows in an object that serves nothing, which erasure and deletion, both
addressed to the object that serves, never reached. Before a move stages anything into the facet the object
form marks it (`FACET_COPY_KEY`, in key-value storage, holding the scope id); the mark is cleared when the
route moves to the facet, or when the copy is wiped. Every stage call carries the move's claim token, so a
run whose claim a later one took over (a wipe's among them) stages nothing after it, and the wipe drops a
stage the facet holds with the rest: staged pages are the scope's rows too, so no order of a lapsed run's
first page and a wipe leaves a stage nothing marks. `wipeFacetCopy` wipes a marked copy under the scope's transition
claim, only while the object form serves (neither the record nor a move's seal names the facet: a facet
that serves is never touched, and a claim admits no move or rollback meanwhile), fenced on the facet's
load marker read under the claim and on the claim's token. It leaves the facet a tombstone naming the
object form, which the next move's load replaces. A withdrawal wipes it (and a withdrawal asked again
wipes what is still marked); a wake whose try fails wipes it once its claim is released, and so does the
platform's own move when it throws. An erasure and a deletion end a paused copy's capture and stage (the
copy then starts again) and wipe a marked copy first, and are refused, with nothing changed, while a move
or a rollback holds the scope or when the facet moved under the wipe, so they are retried rather than
finish with a copy they never reached. An erasure and a move take turns: the erasure (and a deletion) holds the
scope's transition claim from before the wipe until its own work is done (the redaction and the broker's, or the
deletion), and lets it go when it fails too, so a registered move's wake that runs meanwhile (an erasure's own call arms it) is refused, copies
nothing, and moves the scope after, erased. One that dies holding it frees it when the claim's lease lapses
(15 minutes). A deletion also drops the scope's alarm. A scope that was never moved is not asked: nothing is marked, and
its facet is never created. Shown in local workerd (`move.test.ts`): withdrawal, a wake that gives up, the
platform's failed move, erasure, deletion, and a facet that serves, sealed or recorded, left whole.

**A load in pieces.** A forward move's load runs on the facet in bounded steps (`loadStagedStep`), each
one transaction in a request of its own and each followed by a boundary the wake records and pauses at,
so a load need not fit in one request. The first step runs every refusal a whole load runs (the transition
fence, the stage, the target's load marker, the tenant receipt, a kept copy, a condemned attachment),
drops the facet's tables, builds the schema with its indexes (the dump's, and the kernel's list and search
indexes, which each insert then keeps, so no index is built over a whole table at the end), and moves the
facet's write revision on at once. Each next step inserts at most `STAGED_LOAD_PIECE_ROWS` (5000) staged
rows, in stage rowid order; foreign keys are off for the piece alone, since a child table may load before
its parent's. Then each table's foreign keys are checked, a table a step, and a row naming a parent the
dump does not hold refuses the load. The last step writes what a whole load writes after its rows: the
facet's own meta, the copied work settled, the grants re-pointed, the dump's guards and the kernel's state
triggers. A load keeps a module's trigger only when it is a guard (#2836), so a move or a rollback refuses a source
whose module has any other, before its first page: the source's check names each index or trigger a load would leave
out, with its table (`dropsObjects`), and the operator reads which, where the scope still serves, and what to do. One
the load leaves out anyway (added since, or a source too old to say) refuses the try at the last step, before the
seal (`move-module-triggers.test.ts`). A source whose dump the load would refuse whole is refused at the start too
(`objectsRefused`), so no page of it is staged. The facet records where each step stopped in its own key-value storage (`STAGED_LOAD_KEY`), in
the step's transaction, so a step asked again after an eviction goes on from there and doubles nothing;
the wake records only how many steps it has seen (`loading`). From the first step to the last the facet
serves nothing: every call that reaches its store is refused, and the supervisor sends a caller that
addressed it on to the object form, which serves the scope whole. A whole load replaces the part done,
and a first step for another stage begins again over it. A stage lost from under a paused load refuses the
next step, and the copy starts again from the first page. The facet's copy is marked before the first
step, so the wipe a withdrawal, a failed or abandoned try, an erasure or a deletion runs reaches a load
left part done, as it reaches a whole one. Shown in local workerd (`move.test.ts`, `move-load-rollback.test.ts`): pauses between pieces
with the facet refusing, evictions after the first step, after a piece and after the last, a part-done load
wiped by a withdrawal, an erasure and a deletion, a lost stage, and a child table loaded before its
parent, with a dangling row refused by the check and the part done wiped by the platform's failed move.

**Rounds of changes into a load in pieces.** A load whose first step asks for
it (`keepRowids`) inserts each row of a table with a rowid under the rowid it was staged with, which a capture's
pages and changes name it by in the source. Once its rows are all in and before its last step, such a load takes
rounds of the capture's later changes (`applyLoadedChanges`), so the copy can follow a source that keeps taking
writes without staging again. A round is applied exactly, never by a conflict resolution: for each changed row,
the row held under its rowid and every row equal to it on one of the table's unique keys are deleted (on a partial
index's key only where the changed row is in that index too, and a key that cannot be matched so refuses the
round), then the row is inserted under its rowid; a deleted rowid is deleted. During a load the target holds no trigger on
the loaded tables, and the derived tables are built from the final rows when the load closes. A table without a rowid (WITHOUT ROWID, or a column that takes the name) is replaced whole.
Foreign keys are off while a round goes in, as for a piece, and back on once its transaction has committed (read back, so a store left without them says so); the guards and state triggers come with the last step,
after every round, and each round sends the foreign key check back to the first table. The rounds form a chain kept
with the load, in its transaction: each round follows the stage's last batch or the round before it, and starts from
the revision that one ended at, which a stage keeps as its stager names it. A round asked again changes nothing; a
round after a missing one, from another revision, on a stage that kept no revision, or before the load's rows are
all in, is refused. Shown in local workerd
(`exact-apply.test.ts`): steady writes followed round by round with the loaded rows equal to the source's, rowids
included; a unique key swapped between two rows that arrive in different rounds; a row outside a partial unique index
beside an equal row inside it; a rowid another row takes; a table without a rowid replaced whole; a parent changed
with its cascading children kept; a child naming no parent caught after a round; seeded random writes over every kind
of unique key; and the chain's refusals.

**The move follows rounds.** A move loads its pages into a load that keeps rowids, then follows the source's
capture round by round (`follow`, so a round that leaves the capture's log empty keeps it open) and applies each
round to the load as it comes. The rows are counted once, on both sides, when a round first drains the log, in
the source's turn that serves that round: a difference at the same revision is a fault of the copy and fails the
try; a write since is one more round. Only then does the window begin. On a drained round the calls are held,
and a source still at the revision that round ended at has caught up: the load's last steps, the check (facts
only, since the counts and the text's census were compared) and the fenced seal follow, under the hold. The
attachment text came into the load before the rounds, which carried its changes. A source
written since is one more round under the same hold. The copy's progress carries what a continuing run needs
(`rowsIn`, `rounds`, `caughtUp`, `counted`, `chainRevision`), so a copy paused at any boundary goes on from
there, and a copy that starts over counts again. An AUTOINCREMENT table's counter, which no row carries, moves too:
each round sets the load's to the source's at its revision, a frozen load's last step sets it to the source's after
the final batch (a rollback's alike), and the check compares the counters wherever both sides say, so ids the source
used and deleted are never handed out again. The frozen load stays, once per try, for a source that cannot
be followed: one deployed before rounds, a store whose load takes no rounds, a capture whose log outgrew the
bound a move follows (`followBound`), or a source written after every one of `FACET_MOVE_MAX_WINDOWS` (20)
rounds that caught up with it. Measured locally on one large synthetic scope (a laptop, workerd, not a
deployed object): the window was about half a second while the attachment text was carried in it, and about a
sixth of a second once it was not. That says nothing yet about a deployed object. Shown in local workerd (`move-rounds.test.ts`, `busy-move.test.ts`,
`busy-rollback.test.ts`).

**A rollback in pieces.** A rollback's load runs the same steps, on the object form (`loadStagedStep` is
the scope class's, whichever runtime): the object form records each step in its own key-value storage,
and from the first step to the last it serves nothing. The route stays on the facet meanwhile (the record
names it from the rollback's claim until the rollback moves it back), so the facet serves the scope whole,
and a caller that still addresses the object form alone is refused. The platform's rollback
(`rollbackScopeFromFacetLocal`) is driven from one request of the app's, which can be lost or evicted at
any boundary. It records its copy at each boundary in the object form (`FACET_ROLLBACK_KEY`), and only under
the claim it holds, so a run whose lease lapsed records nothing over its successor's. The next rollback,
once that claim has lapsed, continues from the record: the object form goes on from the step it recorded
itself, and a run a step behind it copies again from the start, as a wake does. A run stopped by an error that
says nothing about the copy (a lost connection, an object reset, an internal or overloaded failure: no refusal
code) keeps its capture, its stage and the record, as a pause does; only a definite failure (the rollback gave
up, or a side refused it) ends them and wipes the copy (`definiteMoveFailure`). Before a rollback stages
anything the object form marks itself (`OBJECT_COPY_KEY`, the scope id). While the facet serves, anything
there but the move's tombstone is a copy of the scope that nothing reads: staged pages, a load part done, or
a whole load not yet routed to. `wipeObjectCopy` puts it back to the tombstone under the scope's transition
claim, only while the facet serves, fenced on the object form's own load marker and the claim's token, and
drops any stage held there and ends the rollback's capture on the facet. Every stage call carries the
rollback's claim token, so a run whose claim the wipe took over opens no stage after it. The token is admitted on the facet first,
by taking the facet's own unfinished work back as it is: the one fenced write the facet takes that loads and
seals nothing. A rollback whose lease lapsed can then no longer seal the facet once the wipe has read it
unsealed, and a facet already sealed toward the object form hands the scope to that copy, which is never
wiped. The platform's rollback wipes it when it fails; an erasure and a deletion of a moved scope wipe it
first, in the object form, before the facet runs them (neither is sent under a moved hint), and are
refused with nothing changed while another transition holds the scope. Shown in local workerd
(`move-load-rollback.test.ts`): pauses between pieces with the object form refusing, the platform's driver evicted at
every boundary of the copy and the load (recorded or not), after the work is taken and after the facet's
seal, with writes in the facet during the copy and between the runs, each continued by the next rollback
with nothing lost or doubled; a part-done load wiped, erased and deleted; a facet sealed toward the object
form never wiped; a lapsed rollback's seal refused after a wipe; a lapsed run's first page landing before or
after an erasure, either way (into the facet too), with no stage left; and a copy a transient error stopped,
continued by the next run in its first attempt.

**A time limit on a copy left.** A copy marked by either key that no run will continue (the platform's
rollback kept it after an error that says nothing about it, or a wipe could not run: the claim was held or the
facet changed under it) is wiped once it has been left for a window (`facetMoveWake.keptCopyMs`, by default
`KEPT_COPY_MS`, 15 minutes). The object form keeps a timer for it (`KEPT_COPY_KEY`), started by the call that
kept the copy and by a wipe that could not run, and arms its alarm for the window's end. Its wake wipes the copy
through `wipeFacetCopy` or `wipeObjectCopy`, so the decision is the one above, made under the scope's transition
claim from what serves the scope then: never the side that serves, never a copy the facet is sealed toward (the
route moves back to it instead), and never while a move, a rollback (one by wakes included: the timer takes no
claim over), an erasure or a deletion holds the scope. A copy a move registered on the scope, or a rollback by
wakes, will continue is left to it, and a run that starts again marks its copy afresh and starts the timer over;
a registered move that cannot run here (its switch off, or no tenant) arms no wake of its own, so its copy is
timed too, and its paused copy's capture and stage end first, under the claim, as an erasure's do.
A wipe that cannot run is tried again after the move's growing backoff, each try a line in the log
(`kept-copy-wipe-later`), and after `KEPT_COPY_MAX_TRIES` it stops and says so (`kept-copy-wipe-stopped`), and the
copy waits for a move, a rollback, an erasure or a deletion. A mark the wipe answers is not a copy it may wipe keeps
its timer, said once (`kept-copy-not-wiped`), and counts no try: with no facet class bound the timer arms nothing and
is asked again at each wake, which takes no claim, so the copy has its limit once the class is bound; with a facet
sealed toward a load here that is not whole it is stopped, since each ask would take a claim and ask the facet. A
route moved back clears the mark and the timer. A run that leaves its copy again (the platform's rollback keeping it,
or a run's own wipe that could not run) starts a stopped timer over; a wake that only finds the mark never does. A copy marked with no timer gets one at the scope's
own next wake; a scope that sleeps waits until it wakes, and no pass over scopes looks for one. A scope with no
copy marked pays no alarm and no write for any of this: both marks, and a rollback request (deleted only when
there), are read in the one read its wake makes for a registered move while this object serves, and the rollback copy's mark in the read the sealed rollback's route
already made while the facet serves. A rollback copy's mark found while this object serves (the route back clears
it) is said once in the log (`kept-copy-mark-on-serving-side`) and only the mark goes: this object's rows are the
scope's. Shown in
local workerd (`kept-copy.test.ts`).

**Not built.** What the last step and the check
still do over a whole table: the last step reads each table that holds trash once, to build its purge
index (a partial index, so it writes only the trashed rows), and the check counts each table's rows in
one call on each side. A scope whose load, check and seal take longer than the call hold's bound and that is
written within every one of them (above). And the cost of the
record's read on every call, which a cache would have to bound without letting a route outlive a move.
And a caller that addresses one class directly, as a release that runs the object form alone does, reads a
whole load the other class has not yet routed to, either way.

**What finishes or ends a run that stopped** (#3466). A rollback whose run stopped between the facet's seal
and the route left the record naming a facet that is sealed, so every call was refused until the platform's
next rollback. Its load, recorded in the object form (`noteFacetRollback` with `loaded`), now arms the object
form's alarm for when its claim lapses, and the scope's own wake (`routeSealedRollback`) moves the route back
when the facet answers that it is sealed toward this object and the object holds the copy whole, under a
rollback claim of its own; a wake while the claim is still held comes back at its end. A mark as a copy
(`markCopy`) is bookkeeping, which skipped the refusal every other write to a sealed store meets, so a mark
landing on a tombstone was lost while the scope went live unmarked where it moved: a sealed store now
refuses it (`conflict`), and the mark made again reaches the class the route names. A copy a run continues
counts the continuation on its record before it starts (`stalls`, written by the side that keeps the record:
the object form for a rollback, the registration for a wake), and any boundary the copy reaches writes
fresh progress, which carries none. Past `FACET_MOVE_MAX_STALLS` (3) runs from the same point, the copy is
not continued: the platform's rollback gives up readably, which wipes its copy in the object form while the
facet serves (a facet sealed toward that copy is not given up: the rollback moves its route), and a wake
ends its paused copy and counts a failed attempt, which wipes its copy in the facet while the object form
serves and tries again from the start after its backoff. Shown in local workerd (`move-load-rollback.test.ts`).

## 7. What is not built, and what is not measured

- **Wiring.** The generated entry (D-76) emits a supervisor when declared (§6), and a push can ship
  its facet, behind two switches of one name (#3466). `SCOPE_FACETS` on the control plane says which apps may
  upload one: `on` for every app, or exact registry app IDs, comma-separated; unset, `off` or a value
  it cannot read opens none, and an unreadable one is logged (`facetApps`). On the builder it is `on`
  or off for every build. An app the control plane's setting leaves out still uploads a facet it
  **already runs** (`facetsRunBy`): one shipped by a version its own script, an earlier major's or a
  named environment's serves now, or that an install on no such script is bound to. The plane also
  refuses a version without the facet those scopes need, so refusing both would leave the app with
  nothing to push. Each push records what it ships (`platformScopeFacet`, `platformBrokerFacet`); for a
  version from before the record its stored bundle is read, and where that fails the push is answered
  503 and nothing is uploaded. Staff read which apps the two settings open at
  `GET /api/old-build-paths?only=switches`, and which apps need to be in them at `GET /facet-usage`
  (`facet-usage.ts`): per app, the form of each version that its own script or an earlier major's serves,
  or a scope is on (object, `supervised`, `new-supervised`; the broker in a facet or not) and the scopes on each. It reads
  the directory alone, so a version pushed after 3 December 2026 (for the broker, 16 December) and before
  the record is `unknown`, never a no, and it does not say which scopes stand in a facet, which only each
  scope's own object records (§6). The version a turned script runs is marked `supervisorAlone`, since what it
  declares no longer says it (below). A named environment is seen only through a scope on its script. The answer is whole once its cursor is null. A deployed var holds
  5 KB and a facet carries the kernel, so the upload does not use `SCOPE_FACET`: `substrat push`
  adds the facet to the release as a Text module, `substrat-scope-facet.txt`, inside the bundle
  digest, and the uploader adds a `worker_loader` binding named `SCOPE_LOADER` and has the platform
  entry import that text and publish it under `Symbol.for('substrat.scope-facet')`, where
  `scopeFacetCodeFrom` reads it when no `SCOPE_FACET` var is bound. Every upload of the version
  (push, promote, re-serve, backout) decides the same from the bundle alone
  (`platformScopeFacetDecision`), as the pass box's does: a bundle whose adapter predates reading
  the key, that the platform entry would not wrap, or that binds `SCOPE_LOADER` itself is refused,
  never uploaded with its scopes unservable. Three doors keep a release from deploying where the
  facet is not shipped, so none deploys to fail every scope call:
  - `substrat push` and `substrat preview create` ask the control plane first and refuse unless
    its features header lists `scope-facet`, which it does in its answer about the app the push lands on,
    where `SCOPE_FACETS` opens it or the app already runs it;
    an older control plane lists nothing, so the push is refused;
  - the platform build refuses the entry (`entryVerdict`), for a release from the studio as well,
    unless the builder's own `SCOPE_FACETS` switch is on;
  - the push route refuses a bundle carrying a facet by the same rule, naming the app and the setting.

  `substrat push --check` asks no control plane, so it always refuses an entry that declares
  `scopes: "supervised"`. `substrat serve` does not refuse one, and binds what one needs itself
  (below). The switches are turned on together, by a person: in TEST they are, and production's waits on the
  rest of this section.
- **An entry written by hand.** An app that keeps its own `src/worker.ts` ships both scope forms with

  ```json
  "substrat": { "handWrittenEntry": { "scopes": "new-supervised" } }
  ```

  and three lines in the entry, its own data classes and everything else left as they are:

  ```ts
  export const ScopeDO = defineScopeDO(MODULES, {}, { permissions });
  export const SupervisedScopeDO = defineScopeSupervisorDO({ code: scopeFacetCodeFrom, app: '<slug>' });
  // and in every host the app builds
  new CloudflareScopeHost({ scope: env.SCOPE, permissions, ...supervisedScopesFrom(env) });
  ```

  The push adds the binding, the class and the packaged facet from that declaration, and the switches
  and doors above are the same. The plane says it takes this form under a feature of its own,
  `hand-written-scopes`, since a platform that knows only `scope-facet` would build the release without
  its second class and not say so.

  A generated entry carries both forms because the emitter wrote it. Here the app's source is read
  instead (`handWrittenScopesProblems`), by `substrat push`, `substrat serve` and the platform's build,
  and refused, each part with its remedy, when:
  - `ScopeDO` is anything but the line above over the `MODULES` and `permissions` that
    `substrat.permissions` exports. The facet is packaged from those two alone, so operations of the
    class's own, a `personProfiles` read, other options, other modules or a subclass would hold in the
    object and not in a facet;
  - `SupervisedScopeDO` is missing, or is not the platform's supervisor over this app's facet;
  - any `CloudflareScopeHost` is built without `supervisedScopesFrom(X)` beside `scope: X.SCOPE`, one and
    the same X, or with a spread after either that could replace it: it would address a moved scope's old
    object, which refuses every call;
  - the host class is used for anything but `new` or a type (extended, given another name, handed on by a
    file of the app's), or the adapter is taken whole (`import *`, `export *`, `import()`): a host could
    then be built where nothing reads it;
  - a file loads something that is not followed: a path alias, a name that is not a string written there,
    CommonJS;
  - the deploy config does not bind `ScopeDO` as `SCOPE`, or binds the second class itself.

  The built module must then export both classes. One spelling of each part is taken and relative
  imports are followed, so a shape this cannot read is refused rather than trusted. What it cannot see:
  a module whose behaviour the entry changes at run time (a setter it calls, a list it adds to), which
  the facet's own copy never hears of; a call on `env.SCOPE` made without the host, which the object
  refuses once its scope has moved; a host built inside a declared package, or in a file the app's
  bundler puts in a declared package's place; and an `env` the app puts together itself without the
  binding the push adds, which gives a host that knows one class.

  No other key is taken. A broker's facet, a routes facet and the platform's host read the generated
  entry's declaration, so this is a bridge: an app generates its entry before its routes move.
- **Once every scope of an app is in a facet.** The object form can then go, by binding the supervisor
  class as `SCOPE` in the same script. No push, no promote and no stored version may bind it so
  (`supervisorBoundAsScope`): a scope the object form still serves would be looked for in the other class,
  found nowhere and provisioned again, empty. The platform makes the change itself, with no push of the app
  (`scope-end-form.ts`), by uploading the version a script already runs again. It is built, selected for no
  app in any environment (`SCOPE_END_FORM_APPS`), and has not run outside local workerd:
  - it is per script: the app's own, each earlier major's and each named environment's. The state sits on the
    script's capability record (`scope_form`: `turning`, `supervised`, `returning`), written before the upload,
    and the one function every upload goes through (`deployVerticalScript`) follows it, so a later promote,
    release, re-wrap or store attach keeps the form. A version that could not run there, or that the way back could
    not use (one that does not begin new scopes in a facet, or whose seat cannot put a seated scope on record), is
    refused before its channel moves, at the turn and at each later promote. Both are read off one mark
    (`SCOPE_END_FORM_MARK`), which a bundle holds only where a host calls `supervisedScopesFrom`;
  - staff ask for it (`POST /verticals/:slug/scope-form`, and `GET` to read where a script stands). Every scope
    the directory places on the script, archived ones, previews and children included, and every copy still
    kept there must answer `supervised` with no move and no rollback under way and no copy left unserved in its old object,
    which nothing could reach once that class is unbound, and no rewind hold may stand.
    One that cannot be read refuses it, and so does one on no script whose version names none. There is no override,
    and all of it is judged again right before the upload. Meanwhile no other upload, move, rollback, restore or
    rewind runs on the script, no scope is begun or loaded there, and no write of its settings (a store attach,
    the wire walk), which would send back the `SCOPE` it read before (`script-form-hold.ts`).
    An upload of a version without the two classes holds the script too, when the script has run the supervisor;
  - an isolate from before the upload may answer for a while, so the script is asked until it has said the new
    class three times on end. Until then the change is unfinished, and is asked for again;
  - on a turned script every reconcile of a scope in use says that it exists (`existing`, below);
  - the object form's class stays exported and unbound. No class migration is sent and nothing is deleted;
  - the way back is open whatever the setting says. Every scope answers from its facet, both classes are bound
    again, and every scope is reconciled without the word that it exists: the object form has never heard of one
    that began or arrived meanwhile, and would refuse it. Once every scope answers from its facet through that
    record, each is reconciled again with the word. Then the script is asked once more which class it runs, and every
    scope where it stands, since a late isolate may have answered for one and written nothing; only then does the
    script count as back. One scope begun there goes first, alone: if the release begins it again in the object
    form, nothing else is reconciled and the change stays unfinished. Asking for that again would meet the same, so
    the script may then be turned again over the scopes begun there that do not answer from their facets, asked with
    their number (`born`): their rows stand in the facets, and what one took in the object form meanwhile stays
    behind there. No other scope may be in the object form for it. That copy holds the scope's owner and
    sign-in links, and nothing reaches it while the class is unbound, so its scope is named in the state (`left`)
    through every later one, staff get an operational failure naming it, and an erasure or a deletion of it is
    refused, an erasure staying owed with that reason. Nothing clears such a copy yet. An erasure or a deletion is
    refused for every scope on a script that is on its way back, too: the object form has not been told of them all. A scope that
    began or arrived meanwhile answers nothing from the upload to its reconcile, so the door says how many there
    are and goes on when asked with that number (`born`). A plain preview, a fork or a kept copy among them has no reconcile and has to go first;
  - the state goes with a deleted script, whose name may be used again;
  - **owed before the first app is turned:** a way to clear a copy named in `left`, without which an erasure of its
    scope stays owed with no end, and a real turn and way back in TEST with a scope begun in between;
  - **before the first app is turned**, every control plane that can upload to it has to run this code, and none
    may be rolled back below it while a script has a state: an older one keeps the record and does not follow
    it, so its next upload would bind the object form again.

  What a release carries for it:
  - its host starts with `SCOPE` alone. `supervisedScopesFrom(env)` adds nothing where the second class is
    not bound, in a generated entry as in one written by hand;
  - the supervisor, asked where a scope's move stands, says `supervised` for a scope its facet holds and
    `none` for any other: one never provisioned there, one handed back to the object form, one whose load is
    not finished. An object that only answers to a scope's name is never taken for its facet;
  - the object a scope moved out of stays asleep. Its alarm reads its own tombstone and runs none of the work
    still on record there, which the facet has;
  - a provision or a reconcile may say that the scope exists (`existing`), and is refused (409) with nothing
    written where the deployment holds nothing of it. The platform sends it on a turned script alone;
  - the platform can read the rewind holds (`GET /internal/switch-holds`), which live in an object of the
    class behind `SCOPE` and would not follow the change. The answer names the class it read, so an empty one
    from the other class is never taken for none, and a deployment that cannot answer says so;
  - a push that carries `SupervisedScopeDO` with no `SCOPE_SUPERVISED` binding for it is refused, naming the
    binding. Its host would start, and run every new scope in the object form without a word.
- **Packaging.** What the upload would carry as `SCOPE_FACET` is built by the CLI's
  `bundleScopeFacet` (`packages/cli/src/scope-facet.ts`): `renderScopeFacet` from the model-emit
  the app pins, bundled with esbuild from the app's own directory, so the adapter, the
  kernel and the modules are the versions the entry beside it was built against. The result is one
  module that imports only `cloudflare:*` and node's builtins, since the loader resolves nothing
  beyond it; a pinned model-emit or adapter too old to render or export the facet is refused by
  name. Todo's supervised workerd suite loads its facet from that function, so the fresh-scope,
  no-network and fence tests run on the packaged module. `buildRelease` calls it for a supervised
  entry, once the release's other checks pass (above). A local run does too: `substrat serve` packages the facet of an entry that declares
  `scopes: "supervised"` when it starts, and binds it as the `SCOPE_FACET` var beside a Worker
  Loader as `SCOPE_LOADER` (`localConfigFor`), so the scope is provisioned and its world seated in
  the facet. It is packaged once per run: wrangler's watch rebuilds the entry, which is platform
  code, and not the facet, so a change to the scope's modules needs a restart. The outside-app
  suite (`packages/template-check/outside`) serves a scaffold opted in that way, from the packages
  it pins, and is refused `substrat push --check` of the same entry.
- **What comes with each call (#3466).** As an object, the scope class reads its platform switches
  from its env. A facet's env is empty, so the supervisor reads them from its own env and passes
  them with every call it forwards, the alarm included (`ScopePlatformCall`). Following the broker
  RFC §6.2, the references go with the call, never as constants: a binding cannot be a constant,
  and a value the loader caches under the isolate's id must not differ per scope (§2). A call
  carries which switches are on and, when any of them reaches out, a handle
  (`ScopePlatformHandle`) the facet holds only while that call is inside. Through the handle the
  facet asks its supervisor for three things:
  - the K-69 kick, which the supervisor sends with the control plane's origin and the platform
    secret from its own env, so the secret never enters the facet;
  - a call on the delivery broker (`marks`, `handOff` or `eraseSubject`, nothing else), which
    reaches only the broker of the (tenant, app, environment) the supervisor serves, so the commit's
    handoff and a subject's erasure work in a supervised scope;
  - the scope sweeper's run of this scope's due work, which is how purges due by event run. In a
    facet the due alarm always asks the sweeper, since the app's own host registry lives in the
    script's isolate and not the facet's.

  Each request is checked against the tenant the supervisor pinned (§2) and the scope its object is
  named for, and refused when it names another, or when no tenant is pinned yet. Until the
  platform's first call that pins it (§2), a facet's handoff, kick and sweep are refused like any failure
  of theirs: the handoff keeps its retry, and the pass covers the rest.

  The broker's environment is pinned the same way, and never taken from the facet. When the control
  plane answers the supervisor's own kick with a mode that hands off (`shadow` or `live`), the
  supervisor records the environment that answer confirms in its marker table (`broker_environment`:
  a named environment, or `prod` when the answer names none), and a broker call naming any other
  environment is refused before any broker is reached. With nothing recorded nothing is confirmed,
  and every broker call is refused for now, production's included: a named environment's scope that
  has not yet heard from the control plane must not reach production's broker. Its handoff keeps its
  retry until a kick confirms. The one exception is a standalone script: one that hands off on every
  commit (`SUBSTRAT_DELIVERY_HANDOFF=always`) and has no managed configuration, neither a
  control-plane origin nor the platform credential, all read from the supervisor's own env, which an
  upload sets and the facet cannot. Production's broker answers it from the start. Any part of a
  managed configuration, even an incomplete one, waits for a trusted kick.

  A person's erasure before any confirmation is answered only for a scope that is fresh under this
  guard. The supervisor writes `broker_guard` with its marker's first row, so it covers a scope
  that has refused every handoff since its first call, and no broker in any environment can hold
  its messages. Its erasure is answered, empty, reaching no broker, since a refusal would fail the
  erasure before it reaches the key. A scope first served by an earlier supervisor has no
  `broker_guard`. So does a scope that took in other data or older state through a call the
  supervisor forwards, which clears it for good (`BROKER_GUARD_CLEARED_BY`: a snapshot load under
  every RPC alias it arrives by, a paged stage or its commit, a carry's wipe, a copy's mark set or
  cleared, a kept copy kept or let go, and a point-in-time rewind; the load's private helpers are not
  forwarded at all, since the surface is the written list). A method a deployment adds to what is
  forwarded clears it too, whatever its name: it runs app code the platform does not read, and that
  code may wrap a data load. The guard is removed synchronously, before the forwarded call's first
  await, so a call that fails part-way has removed it as well, and nothing writes it again: a reset
  of the object finds the marker's first row already there. Such a scope may have messages in a
  broker the supervisor cannot name, so its erasure is refused until a kick confirms the environment,
  and the control plane stops the erasure before the key. Whether such a scope should have any other
  erasure path is an owner decision still open (#3466); until it is made, the refusal is the answer.
  The guard is read only while nothing is recorded and past the rollback fence: a recorded
  environment, and the fence, always win over it. Once confirmed, an erasure goes to the confirmed
  environment's broker, the supervisor's record and never the facet's word.

  An answer turning the mode off, with or without an environment, confirms nothing: the control
  plane answers `off` for a tenant with no record too, so it never records, recovers or clears a
  pin. A recorded environment is kept after it, as the scope's own last handoff outlives its mode.
  The record survives a reset of the object. A facet told its environment any other way (the scope's public
  `applyDeliveryMode`, which no platform caller uses today; only the wake applies a mode) hands off
  to a broker the supervisor refuses until the next kick agrees, and its handoff keeps its retry.
  Whether a later answer may move the environment at all, and whether a refused call is logged, are
  open (#3466).

  The scope class reads every
  switch through one seam (`platformSwitches`), so an object reads its env exactly as before, and a
  facet with no call inside reads every switch as off.

  The scope's own reads of the control plane are carried (owner decision 2026-12-08). Where the
  supervisor's upload binds the directory (`CONTROL_PLANE`), each call carries a `directory` switch,
  and a permission check in a scope whose permission source is still the control plane reads the
  directory through the supervisor (`ScopePlatformHandle.directory`), as the object reads it over
  RPC. Only the three reads a check makes are answered (`SCOPE_DIRECTORY_METHODS`: tenant tuples, a
  role, the entitlements), each on the directory's written surface (`CONTROL_PLANE_RPC_METHODS`,
  #3971, held at compile time), and each must name the scope's pinned tenant. A scope provisioned
  through the directory holds no receipt until it is projected, so nothing pins it; until something
  does, a read may name only the tenant the platform's own call in flight names (an invocation's
  tenant argument, or the tenant a live admission carries, which the supervisor writes into the
  socket's attachment itself), and a call naming none reads nothing. A live catch-up pass carries the
  switch and the handle as a call does, so a socket is decided by the read its call was. The runtime
  disposes the handle when its call returns, so a facet cannot keep it. A pushed app's upload never
  binds the directory (the sandbox contract, #302), so its scopes read their own projection, as an
  object's do; the path serves a supervised scope in a script the platform uploads.

  Scope work (its meter, #3316) is carried the same way. A facet's meter counts each invocation's
  rows by origin exactly as the object's does, and where the supervisor's upload binds the dataset
  (`SUBSTRAT_SCOPE_WORK`), each call carries a `scopeWork` switch and the facet hands every count to
  the supervisor (`ScopePlatformHandle.scopeWork`), which writes the point. Who ran it is the
  supervisor's word, never the facet's: the tenant it pinned (absent until it has), the app, the scope
  and its own object id (the one Cloudflare bills the rows under), the release and the deployment
  kind. The facet names only the origin, the entry, the trigger and the three counts, and a count no
  meter writes (an unknown origin or entry, a count that is not a whole non-negative number) is
  refused. The counts are the facet's own report, as an object's are its own. Counts made while no
  call is inside (the facet's constructor, work a call left running) wait, at most 64, for the next
  call, which hands them on or, without the switch, drops them; a reset loses them, as a refused
  point is lost. The supervisor's own rows (its marker table) are not counted, as they were not
  before.

  The platform's profile copy of a person (K-63) is read the same way. `ctx.personProfile` reads the
  tenant's identity directory, which a facet cannot reach, so an app that takes its people from another
  hands its supervisor the reader it hands the scope class (`personProfiles`), each call carries a
  `personProfiles` switch, and the facet asks for the read through `ScopePlatformHandle.personProfile`.
  It names the person and nothing else: the tenant is the pinned one, or until one is the tenant the
  call in flight names, as for a directory read, and the scope is the one the object is named for. Only
  the contract's fields (a name, an address) come back. The supervisor refuses a call that names no
  person and every call in an app that gave it no reader; what the store answers off the contract is
  refused in the facet, by the parse the object form runs, so a caller is told the same in both forms.
  The copy is not the scope's data: a move carries none of it, and the scope reads it at the same key on
  either side (`scope-facets/person-profile.test.ts`; `people-entry/`, both forms of one generated entry).

  These are calls out of the scope; the control plane's calls into it are the next item.
- **The other callers.** The control plane, the delivery broker, the scope sweeper and scope work
  reach a scope through the RPC methods the supervisor forwards, which the local suite drives
  through `CloudflareScopeHost`. `scope-facets/platform.test.ts` runs a supervised scope against a
  real delivery broker and a real scope sweeper, with the control plane's answer to the kick given
  by the suite. The control plane's own calls run against a supervised scope in Todo's suite
  (`demos/todo/test/workerd/supervised.test.ts`), through the generated app's `/internal/*` door
  with the platform secret, as the control plane makes them: the export, a query, a record's
  history, the applied migrations, the database size (the facet's, never the supervisor's), the
  object id, the role state a promote judges, and the scope's journals answer from the facet; a
  snapshot and an export restored into a fresh scope each land in a facet of their own and leave
  the source as it was; and a delete reaps the facet, after which the scope answers as one never
  provisioned here, and the supervisor keeps its marker table (its pinned tenant included) and no
  alarm. A rewind's claim on the scope, held on the switch-holds object (in this script a
  supervisor too), is released by the delete, which swallows a failure to release it, so the suite
  reads the claims back. A copy in pages holds its capture in the facet, so a write the pages never
  read reaches the copy through the change batches, and the copy lands from its stage; a carried
  copy unchanged since its export is wiped and takes a later restore, and one written since is kept
  until a discard fenced on its load marker; a person's events are read in the facet and redacted
  there. Not run: a point-in-time rewind and the bookmarks taken before a migration, which are the
  facet's storage and which local workerd refuses. Scope work's counts run against a supervised
  scope and reach its supervisor's dataset (`scope-facets/scope-work.test.ts`), above.
- **Resuming from a browser.** `vertical-host` hands the scope the client's raw request, so a
  client that can set a header resumes today. A browser cannot set a header on a WebSocket, so a
  browser client resumes only once the live route maps something it can send (a query parameter)
  onto the header, and `@substrat-run/elements` sends it on reconnect.
- **Envelope checks in the supervisor.** The supervisor forwards calls as the scope object takes
  them. Two paths are checked at the supervisor, each `switched` and off by default (#3466). One is a message
  another app's broker relays here through the router (K-74). With `SUBSTRAT_SUPERVISOR_SIGNED_RELAY`
  set to `on`, the relay door does not believe what the platform entry verified, since the script's
  isolate still runs the app's code: it hands the router's two wire headers and the exact body
  (`SignedRelayProof`) to the supervisor of the scope the body names (`relaySigned`, through the
  host's `relaySignedLocal`). The supervisor verifies the router's signature itself
  (`admitSignedRelay`), with the router's keys and the deployment's audience from its own env, and
  admits only an envelope (K-66) naming exactly its pinned tenant, its app and its own
  scope, with the body's tenant, target and caller the signed lines. The envelope names no
  environment and the router relays between production installs only, so a supervisor serving a
  named environment refuses; today's scope supervisor has no record of its environment and serves
  production. Every refusal it can see is made before the nonce is spent, and the nonce is spent in
  the supervisor's own storage (the kernel's nonce tables beside the marker table, never the
  facet's), so a replay is refused. Admitted, the message goes to the broker bound as
  `SUBSTRAT_DELIVERY_BROKER` for the (tenant, app) the supervisor serves: the platform-supplied one,
  never a deployment's own `deliveryBroker`. The facet is not called. A signed envelope naming
  another instance is refused, finally (`forbidden`). A relay with no signature says
  the router does not sign for this deployment (its `WIRE_SIGN` off), so it is refused for now
  (a 503 from the door: the supervisor throws, and the door answers any throw from it with a 503, since only an error's message crosses the hop) and the sending broker keeps it and retries, as it
  does for a scope no platform call has pinned yet. So turning the switch on before the router
  signs holds messages back rather than dropping them.

  The other is a peer call: one app's call to an operation of another's in the same tenant, which
  the router signs for the target scope with the caller it took from its dispatch
  (`/internal/vertical-invoke`). With `SUBSTRAT_SUPERVISOR_SIGNED_PEER` set to `on`, the peer door
  hands the same proof on beside the call (`verticalInvokeLocal`'s `signedPeer`, a trailing argument
  of the scope's `invoke` that the scope itself never reads). Before the call reaches the facet, the
  supervisor verifies it with the same keys, audience and nonce store (`admitSignedPeer`). It admits
  an envelope the router signed, naming exactly its pinned tenant, its app and its own
  scope, with the body's caller the signed one, and the call the script made (tenant,
  scope, caller, operation, idempotency key) the signed call. The caller may arrive in the spelling
  this app's `peers` declare (`peerCallerAt`). The facet then runs the signed body's operation and
  input, whatever input the script passed, and is never handed the proof. A refusal is the invoke's
  failure envelope, so its code crosses the hop. A call signed for another instance, or made other
  than signed, is `forbidden`. One with no signature, one whose signature is no longer current, and a
  call to a scope no platform call has pinned are `unavailable` for now.

  The control plane places one peer call itself: the one it delivers from a calling app's queue. It is
  admitted on the same checks with the platform's key (`SUBSTRAT_WIRE_PLATFORM_KEYS`) in place of the
  router's. Its envelope names no app and no caller, so the audience, this deployment's own name, binds
  it to the app, and the caller is the signed body's, which the control plane took from the scope it
  drained the call from. It is admitted at one target alone, the peer door with the queued mark in its
  query (`QUEUED_PEER_CALL_TARGET`, K-81), and only when the script made it as a queued call. The router's
  call is never admitted as one, since on a queued call the calling app may start a process. An envelope
  an app signs with a key of its own, or one the router's key signs in the platform's name, is refused. A call made for a person (`onBehalf`) is not checked here, and neither is a
  scope served as an object, which ignores the proof. Every other path, the control plane's calls
  but the five below included, is still forwarded unchecked.

  What this covers is production's synchronous peer call. Peer calls run in a matching named
  environment too (D-83: a named environment's scope reaches the same environment's scope of the
  target app, `environmentPeerResolutionIn`), and the control plane places the queued leg of one
  through the router's peer transport. The switch changes them as follows, which the suite pins. Off, the default, a named environment's call runs at its
  pair as before. On, its envelope names no environment and the supervisor knows none of its own, so
  it is judged by the same pins as production's: admitted only at the scope it was signed
  for, never at production's install. The switch widens no signer's trust. A proof is admitted once, whatever happens to its call. When the facet answers a signed
  call as moved (the scope restarted after the door's gate read it, or a later move overtook the call; nothing ran), the door gates
  again and sends the identical proof. Its nonce stays spent and nothing is admitted on it, but the
  supervisor, which keeps a digest of that proof in memory until the proof expires (at most 64),
  refuses the first such send as `unavailable` ("make the call again") rather than as a replay. Any
  other send of it, and every send after a reset, is refused as a replay. The supervisor cannot re-run
  the door's gate itself: the gate's hold half is the host's read of the deployment's hold store, not
  the scope's. The switch stays off in every environment
  until the app pair, the signers' coverage and the owner's choices are verified.

  The third is the first group of the control plane's own calls: the export, a restore, a
  point-in-time rewind, a person's redaction and a scope's delete, the door routes
  `PLATFORM_SIGNED_SCOPE_CALLS` lists with the scope methods each may reach (`exportDump`,
  `exportDumpStamped`, `importDumpChecked`, `importDumpJudged`, `rewindToBookmark`, `redactSubject`,
  `destroyStorage`). With `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM` set to `on`, `vertical-host`'s door
  reads the exact body before it parses it and hands the control plane's two wire headers, the body,
  the method and the target (`SignedPlatformProof`) to the host (`withPlatformProof`), which makes a
  held method through `serveSigned` on whichever class serves the scope, never under a moved hint, so
  a proof reaches a supervisor once. A call with no envelope is held too, and refused there. The
  platform entry hands the control plane's `call` envelope and signature on as it verified them, in
  every gate state, so the door has them however the call was admitted. A router's call the envelope
  alone admits carries them past it only on a path whose own switch is on (a peer call, a relay). The supervisor verifies it
  before the facet is called (`admitSignedPlatform`), with the platform's keys
  (`SUBSTRAT_WIRE_PLATFORM_KEYS`) and the deployment's audience from its own env: only a version 2
  `call` the platform signed as itself, naming its pinned tenant (any before a pin, since a restore
  can be a fresh scope's first call) and its own scope, at a target whose path reaches the method, so
  a signed export cannot be spent on a delete, with the request line and body the signed ones, and
  with the arguments the body asks for: the subject of a redaction, the bookmark and `force` of a
  rewind, and a restore's scope and load options, every option the door derives from the body and no
  other. A restore's dump travels once, in the body: the stub leaves it out of the arguments whenever
  it carries a proof, the supervisor refuses a call that carries one of its own and loads the body's
  (as the door's schema keeps it), so the call stays under the 32 MiB a Durable Object RPC message
  holds wherever one copy does. The object form, and a supervisor with the switch off, read it from the
  body without verifying it, which trusts the body as far as the arguments were trusted before. The app's code shares the isolate with the door,
  so without that it could spend a proof it saw first on arguments of its own. A platform call names
  no app; the audience, which is the deployment's own, binds it to this one. Every refusal is made
  before the nonce is spent, in the supervisor's storage. A delete through a door view destroys the
  scope before it wipes the app's declared stores, so a refused delete leaves both whole. With no signature, a held method is refused for now;
  a version 1 envelope (`malformed` since version 2 became the only one, #4347), or one signed for
  another instance, route or body, is refused finally. Both
  are a throw, which the control plane sees as its call failing: unlike a relay, nothing retries it.
  So this switch is turned on for a deployment only once the control plane signs for it
  (`WIRE_SIGN`, always version 2), or every export, restore and delete of its supervised scopes fails. A
  scope served as an object runs the call as `serveCall` would. Shown in local workerd
  (`scope-facets/signed-platform.test.ts`). The control plane's other calls (the queries, history,
  migrations, size, role state, journals, snapshots, copies and the member doors) are not held yet.

  **Who gets a switch.** Each of the three is bound on a pushed script by the uploader alone, for the
  apps a control plane setting names (`all`, or registry app ids; off by default):
  `SUPERVISOR_SIGNED_RELAY_APPS`, `SUPERVISOR_SIGNED_PEER_APPS` and `SUPERVISOR_SIGNED_PLATFORM_APPS`, at
  the app's next upload or serve. A named app gets a path only where its release can take it whole
  (`supervisorSignedRefusal`): a scope facet, a supervisor and a door that carry the switch, each
  read from the bundle by its key (`SUPERVISOR_VERIFIES_SIGNED_KEY`, `DOOR_HANDS_SIGNED_KEY`), and the
  key lists and audience in the same upload. The peer path asks for one key more
  (`SUPERVISOR_ADMITS_QUEUED_PEER_KEY`), since published adapters carry the first and refuse the control
  plane's queued call. The relay also needs the platform's broker, and a release that runs
  the supervisor alone, since a scope still served as an object takes no signed relay. The control plane's
  calls also need the release to keep nonces. The control plane's own settings can hold a path for every app
  (`supervisorSignedHeld`): the relay while `ENVIRONMENT_BROKER_RELAY` is on, since a supervisor refuses a relay
  naming an environment for good, and the control plane's calls and the peer path while its `WIRE_SIGN` is not on. Otherwise
  the variable is not bound, the reason is logged, and the release uploads as before. All of it is read at the
  upload, and nothing takes a bound variable off until the next one. So an app is taken out of the setting and
  uploaded again before any of these: `ENVIRONMENT_BROKER_RELAY` goes on, either signer's `WIRE_SIGN` goes off,
  or the script's key lists are withdrawn, which the fleet walk does without an upload and without touching these
  variables. Two things are checked by hand, since no upload sees them: before the relay's or the peer path's
  setting names an app, that the router signs, and before the relay's, where `ENVIRONMENT_BROKER_RELAY` was on, that no message for a named environment is
  still queued, because the router's own switch of that name may still carry it and the supervisor would refuse
  it for good. No environment sets any of the three.
- **Edge figures.** Everything above was run in local workerd only, since there is no test account
  on the edge for this work. The spikes' edge numbers (`spikes/scope-facet-kernel`: a cold load of
  0.3 to 0.6 s per object, an isolate per object in practice) are not re-measured here. Also not
  measured: memory per facet, a `limits.cpuMs` per call, and whether the bill counts isolate ids or
  isolates.

## 8. The delivery broker as a facet

The same two layers serve the delivery broker (#3466, broker RFC §6.2), one object per
`brokerName(tenant, app, environment)` as today. Both halves are in `@substrat-run/adapter-cloudflare`:
`defineDeliveryBrokerSupervisorDO` and `defineDeliveryBrokerFacet`, with the platform's receivers as
`definePlatformDeliveryBrokerFacet`. A deployed script runs one only where its release declares
`substrat.entry.broker: "supervised"` and the control plane ships facets (below, **An upload carries
it**); everywhere else the uploader's broker (`SubstratDeliveryBrokerDO`) forwards to a broker object,
and every broker runs as it did. The local suite is `packages/adapter-cloudflare/broker-facets/`, run by
`vitest.broker-facets.config.ts`.

- **The facet** is the broker class unchanged (`brokerClass` in `delivery-broker-do.ts`, run as a
  facet): its store, retries, pauses, lanes and dead letter over the facet's own SQLite. It sets no
  alarm, and answers `supervisedCall(method, args, handle)` with the value and the broker's next wake,
  read from its store after the call.
- **The supervisor** forwards the broker's RPC surface, read off the class the platform supplies, so a
  method added there reaches a supervised broker too. It arms its alarm before every call but a read
  (`BROKER_READ_METHODS`, which accept and move nothing) and moves it to the facet's wake afterwards, as
  §3 does for a scope, and arms again before it forwards an alarm. A handle is held (`dup`) until no
  call is inside the facet, since a receiver may use the newest call's handle while its own call runs.
- **The pins** come from the object's name, never from the facet. An object with no name, or named for
  another app than the script's, refuses every call. A call naming another tenant than the name's
  (`handOff`, `marks`, `eraseSubject`, and a relayed envelope's `acceptRelayed`) is refused before it reaches the facet. The isolate id is
  `<release>:broker:<name>`, so the name is compiled into the facet's entry as a constant
  (`SUBSTRAT_BROKER_NAME`): no two objects of one isolate differ in it. When the script binds anything
  the broker is observed by (below), what it binds is the other constant (`SUBSTRAT_BROKER_CARRIED`),
  and the id ends with it, `<release>:broker:<name>:<carried>`, so it cannot differ in that either.
- **What reaches out** goes through a handle made per call (`BrokerPlatformHandle`): a scope's intent
  or event state, a scope's witness, the control plane's drain and lake ship, and a queued peer call's
  delivery (D-90), which the supervisor runs whole, as the object form's broker does: the facet names the
  call, and never reads it, says what became of it or settles it. The `SCOPE` namespace, the
  control plane's origin and the platform secret stay in the supervisor. A scope is reachable only once a
  handoff from it has passed through the supervisor, which records it in its own table: the `SCOPE`
  namespace holds every tenant's scopes, and a scope id alone does not say whose it is. A failed ask
  comes back as values (`BrokerAsk`), since a `DeliveryFailure`'s status and retry-after do not survive
  the RPC hop, and the facet throws it again for the broker's policy.
- **The fences** are §5's, for a broker: the supervisor refuses an object whose own storage holds rows
  in any `broker_*` table, or a counter one left (`holdsBrokerData`), with `BrokerFacetFenced`, and writes the same marker,
  `_substrat_supervisor`, which the broker class as an object refuses to construct on
  (`BrokerSupervisedFenced`). No broker's state moves.

Shown in local workerd: the facet's env holds its name and nothing else and its `fetch` is refused; a
handoff, the alarm that delivers it, a failed attempt's retry and the ack each survive facet reloads
and a reset of the whole object; every request outside the pins is refused before it reaches a scope or
the control plane; and both fences.

**The packaged module.** What a supervised broker's facet is loaded from is built by the CLI:
`bundleBrokerFacet` in `@substrat-run/cli` bundles `definePlatformDeliveryBrokerFacet()` from the
adapter-cloudflare and kernel the app pins, never the CLI's own, into one ES module exporting
`BrokerFacet` and importing only `cloudflare:*` and node's builtins. The platform's broker reads no
module of the app, so nothing of the app is rendered into it. A script hands that text to the
supervisor as the `SUBSTRAT_BROKER_FACET` var, and `brokerFacetCodeFrom` in the adapter reads it as the
supervisor's `code`, refusing an empty one. Todo's `test/workerd-broker/` suite
(`vitest.broker-facet.config.ts`) loads its broker from that module, bundled from Todo's packages: a
handoff, delivered by the alarm, and what the broker holds kept across a facet reload.

**A local run serves it**, behind its own opt-in, off by default: `substrat.entry.broker:
"supervised"`, accepted only beside `substrat.entry.scopes: "supervised"` or `"new-supervised"` (below,
**Beside both scope classes**) and refused before any workerd starts when given alone, since the broker's supervisor reaches the app's scopes through their supervisor and loads
through the same loader. The generated entry then also exports the broker's supervisor
(`DeliveryBrokerDO`), and `substrat serve` binds it as `SUBSTRAT_DELIVERY_BROKER` with a local
migration, its facet the packaged broker as the `SUBSTRAT_BROKER_FACET` var. `brokerFacetCodeFrom`
also reads the text a script published from a Text module (`BROKER_FACET_KEY`), as a scope's facet is
read in a deployed script; the var wins (`test/workerd-broker/` holds both). With no opt-in, or scopes alone, nothing changes: the entry
is byte for byte what it was, and no broker is bound locally. Without a control
plane a local scope hands nothing off unless `SUBSTRAT_DELIVERY_HANDOFF` is `always`. A local run binds
the platform credential for its internal routes, which alone would make its scope supervisor an
incomplete managed configuration that waits for a trusted kick. So serve also sets its local-serve marker
(`SUBSTRAT_LOCAL_SERVE`, naming the dev node), and only with the broker opt-in. The supervisor reads it
as a standalone script's evidence only with every commit handed off, no control plane configured, and
the dev node's own tenant pinned and scope named (`localServeStandalone`); an environment a trusted kick
recorded still wins. The marker is in the platform's `SUBSTRAT_` namespace, which no pushed bundle may
declare and no env spec may name, and serve refuses a project that sets it. Todo's
`test/workerd-supervised-broker/` runs both opt-ins with `serve`'s bindings, the whole packaged broker
in its var: a write's events are handed off through the scope's supervisor and delivered by the
supervised broker to each receiver they are owed. A local run has no control plane for the broker's
receivers to ask either. The live receiver reads an intent's state before it asks for a drain, so a mail
intent is delivered once serve's own mail drain has settled it (on the kick a response carries, or the
minute's sweep); until then its ask fails and it retries under the broker's policy, as any failed delivery
does. Any other intent stays pending, as it does in a local run without the broker, and the lake
receiver's ask fails and is retried the same way. The suite gives the broker's supervisor alone a
control-plane address it answers, to show the lake receiver's ask; the scope's supervisor runs on serve's
vars. Whether production takes one opt-in or the two
together is an owner's rollout decision.

What a broker is observed by is carried through the same handle (#3474, #3472): the telemetry dataset
and the two lake streams, the counts' and the delivery events'. Each is a binding a broker as an object
reads from its env. The supervisor names the ones its script binds to the facet, and the facet's
broker opens with a sink for each that hands what it would have written to the handle
(`definePlatformDeliveryBrokerFacet`): its points are held through a call and handed on at its end, in
one batch, and a ship resolves once the supervisor's stream has the rows, so a count or a delivery event
is marked shipped only then, as one sent straight to a stream is. The supervisor writes nothing the
broker it serves would not: every point and delivery event must name its tenant, app and environment,
and each count row must be the one its pins build for that count (key and row both), or the whole batch
is refused. A refused batch of counts or delivery events stays in the facet for the next ship; a refused
or failed telemetry batch is dropped, as a failed `writeDataPoint` is, since the facet has let go of its
points when it hands them on. A binding the script lacks is off, as in a script that binds none, and the
facet records no delivery events for it. Held in local workerd
(`packages/adapter-cloudflare/broker-facets/`).

**An upload carries it** (#3466), `switched` behind a setting of the control plane's own, `BROKER_FACETS`,
in the forms `SCOPE_FACETS` takes (§7) and never opened by it, since this step is one-way (below).
`substrat push` asks the control plane first and refuses unless it lists `broker-facet` in its features
header for the app, which it does only beside `scope-facet`;
then `buildRelease` packages the broker (`bundleBrokerFacet`, from the adapter-cloudflare and kernel the
app pins) into the release as a second Text module, `substrat-broker-facet.txt`, inside the bundle
digest. The platform build adds it only where the builder's `SCOPE_FACETS` switch is on and refuses the
release otherwise, and `substrat push --check`, which asks no control plane, always refuses it. The
push route refuses a bundle carrying one unless that setting opens it for the app or the app already runs one, and then only beside a
scope facet the same upload ships, with the platform's own broker supplied, and from an
adapter-cloudflare that reads the published text (`platformBrokerFacetDecision`; every later upload of
the version reads the same answer from the same bundle). The class the uploader binds as
`SUBSTRAT_DELIVERY_BROKER` stays the platform's `SubstratDeliveryBrokerDO`: the generated entry
registers the broker's supervisor where that class looks for the broker to forward to
(`registerSupervisedDeliveryBroker`, under `PLATFORM_DELIVERY_BROKER_KEY`), so every binding that follows
the broker decision (the relay's transport, the lake writer, the issuer's mail, the telemetry) is given
as before, and no class or migration of the app's own is added. The platform entry imports the text and
publishes it under `Symbol.for('substrat.broker-facet')`, where `brokerFacetCodeFrom` reads it, and the
supervisor loads it through the scope facet's `SCOPE_LOADER`. Held by
`packages/control-plane-api/test/platform-entry.workerd.test.ts`: the wrapped bundle's supplied class
forwards to the registered supervisor, which loads the published broker facet through the loader.

**Beside both scope classes** (step A). An app that declares `scopes: "new-supervised"` may declare the
broker too. Its brokers may already hold rows, which the forward fence refuses, so each broker object
takes one form when it is constructed (`chooseBrokerForm`):
one whose own storage holds rows in a `broker_*` table, or a counter one left, and carries no supervisor marker stays the object
broker, and every other runs through the supervisor. The generated entry asks for this
(`registerSupervisedDeliveryBroker(DeliveryBrokerDO, { keepObjectBrokers: true })`), keeping the object
broker `defineScopeDO` registered first. Step A changes *which* form a broker takes, never *what* it
holds: no row moves, an object holding rows keeps them, and a fresh broker starts in the facet. A broker
that took a scope's handoff keeps its marks for good (`broker_marks` is never pruned), so it stays an
object. The one broker that changes form is one whose tables are all empty and that never numbered a delivery
event, which only a broker that never took a handoff reaches (relay-only, after its prune window): it wakes
as the supervisor, with nothing owed, and nothing is delivered again. The counter of its delivery events
outlives their rows and is part of the lake's key, so a broker that has one stays an object. The choice reads `sqlite_master` once and then at most one
row of one table per construction, whatever the broker holds; an object a supervisor served costs only
the marker's lookup. `scopes: "supervised"` keeps the plain registration, and a broker with every scope an
object stays refused. The CLI refuses a pinned model-emit that does not render the option, and the push
route refuses a two-class bundle whose adapter-cloudflare does not keep the objects
(`PLATFORM_BROKER_TWO_FORMS_KEY`). Held in local workerd
(`packages/adapter-cloudflare/broker-facets/two-forms.test.ts`): an object holding rows stays one and
serves, an empty broker over a tenant's object scopes delivers each intent once, the emptied broker
wakes as the supervisor, and the read budget.

**Moving a broker between the two forms** (step B, `broker-mover.ts`). Staff ask for one, through the control
plane, for one broker on one script (`POST …/broker/move`, `broker-move-door.ts`), and only where
`BROKER_MOVES` is on; it is off by default. The control plane asks the app's own deployment, on
`/internal/broker/move`, and the supplied broker class forwards the call. Every broker of an app
that keeps both forms is opened through `MovableBroker`, which answers through the form the storage chose.
Asked, it stops at its own alarm: from there every call, an erasure included, is refused with
`BrokerMoving`, which every caller takes as "ask again". The rows are copied into the other database and
the two compared (`broker-move.ts`). Then one transaction in the object writes or drops the supervisor
marker, carries the scopes the facet may reach and the next wake, and on the way into the facet deletes
the object's rows, so there is never a second copy an erasure would have to know of. The object restarts
itself, and the next call opens the new form. On the way back the facet's rows are deleted before the
object answers. A stop at any point leaves one whole side: the next wake begins another copy, and past the
deadline the source serves again. Two key-value entries in the object hold it, `broker:moving` while a
move runs and `broker:last-move` after one, which also keeps a broker without rows in the object form it
was moved to. Held by `packages/adapter-cloudflare/broker-facets/mover.test.ts`.

A move is asked with a limit on rows and bytes, both or neither, and never above a fixed most; the usual and
the most are chosen, and not measured on a deployed object. It is also given a last moment, after which it
copies nothing, and is refused where the served version was not pushed with both forms.

**The hold on the script** (`broker-script-hold.ts`). A version from before the move does not know a half
copy, nor a broker that is shut. So a move holds its script, exclusively, for five minutes at most, and every
upload onto a script and every deletion of one takes a shared hold: a promote, a serve, a release into an
earlier major, the platform's own rebuilds, and the passes that delete scripts. Whoever comes second is
refused with a conflict before anything moved. An upload's or a deletion's
hold is fifteen minutes, taken anew every five for as long as the write is waited for. A move's is dropped when the
broker itself says that nothing moves; a call that got no answer leaves it to lapse. **Owed before the first turn of a script** (a change of what it
binds as `SCOPE`): a turn and a broker's move have to refuse each other. This hold alone does not do that.

**Putting a broker back** (`broker-door.ts`). The rows from before a move into the facet are deleted in the
switch, so the way back to them is a point-in-time recovery of the object. That brings back rows of people
erased since, so a recovered object must not answer before those erasures have run again. It therefore opens
shut: the switch reads the object's bookmark after it wrote a note into the move's mark, and the note comes
back with the recovery. Shut, a broker answers nobody, an erasure included, which stays owed; its alarm does
nothing, and it writes and deletes nothing. Staff's calls, each under `POST …/broker/move/<step>`:

| Step | What it does |
|---|---|
| `shut` | shuts the facet, then reads its numbering, its daily counts, its erased people and the messages it took since the switch and still holds |
| `put-back` | recovers the object to the bookmark of the switch; it comes back shut. Refused unless the call says `{ losesTaken: <the number shut read> }`, and where the broker was opened and shut again since that was read |
| `open` | runs every erasure the directory knows of, done or owed, and those only the facet knew; then deletes the facet, and the object answers |
| `cancel` | the facet answers again, as before `shut`. Refused once the broker is an object: `open` opens that |
| `undo` | recovers the object to where `shut` left it |

**The ordinary way back is a move to `object`**: it copies every row the facet has, so nothing is lost. It needs a
served version with both forms, so an app on the platform's host goes back in this order: serve such a version,
move each broker, then the script. The script itself goes back only to a version that still ships the broker's
facet, wherever its brokers live by then: the upload of any other is refused (below).

A put-back is for a facet whose own rows can be read but not trusted. It restores none of the messages the facet
took since the switch. **A facet that cannot be read has no way back for staff today**: `shut` reads it, and where
it does not answer the broker stays shut and nothing is recorded, which `put-back` needs; a move to `object` reads
the same rows. Owed before the first real move of a broker.

After a put-back, a message that waited at the switch and was delivered since is offered again and not acted on
again, however long ago the switch was:

- **An intent, a peer call, an event for the lake**: the receiver first asks the sending scope, and a row the scope
  has settled or pruned since reads as done (`liveIntentReceiver`, `peerIntentReceiver`, `lakeEventReceiver`). Tested
  over a put-back for an intent alone (`door.test.ts`), and for the other two in the receivers' own kernel tests.
- **An event for another app**: that app's scope drops it by its id, which its import journal keeps without an end
  (`_substrat_imports`; only a replay staff ask for clears it). Read from the code, not tested over a put-back.
- **Owed before the relay is bound anywhere** (`SUPERVISOR_RELAY_SERVICE`, unset everywhere): the outcome of a
  request to another app is handed to the waiting scope under an idempotency key kept for 24 hours
  (`relayResumeKey`), so one handed over before the put-back and older than that would run again.

The control plane writes each call to the admin log before it is made and again with how it ended
(`moveDeliveryBroker`). What `shut` read stands in that row: numbers, and the ids of erased people the
directory does not know, of which none is expected. It also has the ids of the messages taken since the
switch, at most 1,000 of them (`BROKER_TAKEN_KEPT`) beside their full number: past that the list does not name every
message a put-back loses. Without that row nothing is put back, and what was put
back is not opened. A facet that answers after a recovery was asked for is shut again and compared with the
row: it answers only if it has everything the row says, and after every erasure ran in it. Where no recovery
was asked for, the facet's rows are the newest there are, so `cancel` needs no row, and a `shut` that failed
halfway is ended with it. An instance that has left the app since is still asked about, where the directory
says it was on this script; any other the broker names is refused, by its id. The script is held
for as long as the broker is shut, thirty days from the last read of its state (a read after that takes the
hold again), and staff see an issue that says since when. A `shut` taking the hold and a read letting go of it
wait for each other (`brokerShutLockKey`). An object also opens shut, with no call made, on the mark of a move that stopped at its
switch; `open` opens that one too. **Not shown on a deployed object**: what a recovery of the object does to
the facet's own rows, so nothing should rely on `undo`. Messages the facet took since the switch are listed
and not put back. The facet's daily counts from the day of the switch on are read by `shut`, kept in its
row (a thousand at most, the newest days first) and carried over by `open`, the higher number of each. A broker
built before that says none: its counts go on from those of the switch, what the facet had not sent to the lake
is lost, and on a day it had sent more, new counts are not seen there until they pass that number. Nothing
bills or limits by these counts today. Held by `packages/adapter-cloudflare/broker-facets/door.test.ts` and
`packages/control-plane-api/test/broker-move-door.test.ts`.

**A one-way step.** Once a version that serves its broker through the supervisor runs on a script, its
brokers are facets, and the broker class as an object refuses every one of them. So pushing such a
version is a one-way step for the app. The push records it with the version (`platformBrokerFacet`,
written by the control plane only: a push cannot send it, and the publish route refuses a manifest that
does), and an upload of a version without the broker facet onto a script whose current version recorded
it is refused, naming both versions (`brokerFacetDropRefusal`). It is judged on the version the script
runs now, which is exact: a script takes a version without the facet only from one that has none. A
promote is refused before the channel moves, on the records, and where the incoming version's push
recorded nothing (a backout to a version pushed before the record), on that version's own bundle; serve in
place and an environment's serve are refused again from the bundle, after only reads, so a refused serve
has uploaded, moved and deleted nothing; a version's own script uploaded again holds its own record to its
own bundle. Pinning a scope, rebinding it and carrying a preview move scopes
between scripts and change no script's code, so they are not refused: a scope's handoff then reaches
that script's broker, which has its own storage. A script whose current version recorded nothing reads
as false. That is the stated exception: a script whose supervised broker came from a version pushed before
the record, or pushed through an older control plane, is not guarded until a version pushed since runs on
it.

**The control plane's floor.** A control plane older than step A's release ships the broker facet beside
a two-class bundle whatever its adapter, and refuses no upload by the record. Once an app has pushed the
broker beside `"new-supervised"`, rolling the control plane back below that release is not a way back:
an older adapter's supervisor would refuse every broker holding rows. That release is the control plane's
floor for such an app, written here and in its pull request. An older control plane reads the record as
absent rather than failing, and never erases one, since only a push writes the stored manifest; but a
version pushed through one (while the new release deploys, or after a rollback) carries no record, and
falls into the exception above. Nor are the settings (`SCOPE_FACETS`, `BROKER_FACETS`) a way back for such
an app: taking it out of them changes nothing for it while a script of its runs the broker's facet. A push
that carries the facet is still taken, since the app already runs it (§7), and one without it is still
refused at every promote and serve onto the script. They stop only an app that runs none yet. A version
accepted while it was named is still served, so an app that pushed one can be promoted to it later.

**The relay** (#3469, #3491) is carried through the same handle. Where the supervisor's script binds the
relay's transport (`SUPERVISOR_RELAY_BINDING`, which the uploader gives a script carrying the platform's
broker behind `SUPERVISOR_RELAY_SERVICE`) and the supervisor was given the app's modules and permissions
(`relayHost`, which the generated entry passes from its provision module), the facet is told the relay is
carried, and the version's declared imports (`RELAY_IMPORTS_BINDING`) are compiled into its entry beside
its name, the isolate id carrying their digest. Its broker then opens with a relay whose router and scope
ends are calls on the handle: the router's `subscribers` and `relay`, the producer's export read, the
delivery into this app's scope, and a request's outcome handed to its waiting scope. The supervisor runs
them as the object form's broker does (`platformBrokerRelay`: the router binding, and the app's own host
over its scopes), each refused before anything is reached unless it names the broker's tenant; the
router holds the sending scope to its directory, and the host's door holds a scope to the tenant. A
failure past the pins comes back as values, so the relay's policy reads its status and retry-after.
Without the transport or the modules, nothing is carried, the handle refuses every relay call, and the
broker answers a relayed message `no-broker`, as a script that binds none does. Held in local workerd
(`packages/adapter-cloudflare/broker-facets/`). The router still holds every call (RFC §6.4), so a hop
fails and is retried there as it does for a broker object.

## 9. The app's routes out of the script's isolate (RFC §6.4)

The script's main module is the platform entry, but it wraps the app's own entry, which `substrat push`
built with the packages the app pins. Everything in that bundle runs in the script's isolate: the
generated entry, the app's routes module (`entry.routes`) and its door hooks (`entry.door`). The
supervisor pins the tenant on every call it forwards (§2), but a route or a hook runs before the
supervisor is reached. So the tenant in a gated call or a container's public read is still the app's
claim, and so are the egress gate's tenant line and the lake writer's tenant. RFC §6.4 asks that the
script's isolate run no code the app wrote.

**Decided: alternative A** (2026-12-17, over B, which replaces app-written routes with a closed
vocabulary in the model). A's parts:

- **The script.** For an app on Track B the uploader assembles the main module from the platform's own
  build, as it supplies the sweeper and the broker today. The platform entry, a dispatcher that reads
  the version's declared operations as data, and the door's sign-in all come from that build. The app's
  code travels as Text modules: the scope facet and the broker facet as now, plus a **routes facet**
  holding its routes and door modules, which the CLI packs as it packs the scope facet.
- **The script's host** is built from the version's declarations as data: manifests, migrations,
  permissions, jobs, schedules and operation schemas, read from what the push stored. Today the
  generated entry registers the app's `MODULES` with `CloudflareScopeHost` in the script. The script
  host never runs those handlers for a supervised scope, since the facet does, but registration takes
  them. The same holds for the entry's `WORLD`, its `envSpec` and the operation schemas that
  `mountOperations` parses with. Step one needs a registration the host accepts without code.
- **The isolate.** The dispatcher verifies the router's assertion and loads the routes facet through
  the Worker Loader with the id (release, tenant, app). `globalOutbound` is the egress gate, and the env
  holds only the handles below.
- **The handles** are loopback entrypoints whose props pin the asserted tenant. They are not RPC
  targets made in a request, because the loader caches the isolate and keeps the env of its first load.
  `door`, `stub` and `nodeFor` are RPC on them. **A live read is the one fetch**: workerd cannot
  serialize a WebSocket across RPC (`DataCloneError`), and through a handle's `fetch` the `101` and its
  socket pass both hops. A shim on the routes side keeps `door.liveReads(env).subscribe(…)` as the
  app's API and turns it into that fetch.
- **The door hooks** (`me`, `admits`, `ownerClaim.onClaimed`, `invites.send` and `cancel`) run in the
  routes isolate. The platform's door calls them through the routes facet's entrypoint, each with a
  scope handle pinned to the request's tenant.
- **The switch** is its own, off everywhere, and applies only to an app whose release declares
  `substrat.entry.scopes` as `"supervised"` or `"new-supervised"`. For such an app, push refuses an
  entry that is not the one `renderEntry` renders from its declarations.

What it buys: the platform pins the tenant before any app code runs. Row 33's exit claim and the lake
writer's tenant become the platform's, and the relay can admit apps the platform did not write. What
stays: the Worker Loader's isolate boundary, the same one the facets rest on, and an app can still
forge within its own tenant. What it costs: one isolate per (release, tenant, app), or per scope while the egress gate is on, with traffic on its
own routes (declared operations go straight through the dispatcher), a cold start per tenant after
eviction (not measured), and one hop inside the process per route call.

**Built so far:** the live read's half, in `@substrat-run/adapter-cloudflare`, called by nothing yet.
`loadRoutesFacet` loads a routes facet under `routesFacetId` (release, tenant, app) with the handles
alone in its env and the network the platform passes. `defineRoutesLiveDoor` is the live handle (bound
as `SUBSTRAT_LIVE`), a fetcher whose props pin the tenant. It reads the ask, opens the subscription
with the platform's host as that tenant, and answers a host refusal as its problem document, since a
typed error does not survive the hop. `liveReadsThrough`, from the `./routes-facet` subpath, imports no
host. It is the app's `live.subscribe(…)` over the handle: the upgrade as it came, with the scope, the
principal, the expiry and the narrowing in one header. A vouched or checked root travels with its kind
named and is branded again by the kernel's own constructors, and the tenant is not sent.

The door, its first part, in `@substrat-run/vertical-host`, called by nothing yet:

- `routesFacetDispatch` (`./routes-door`) stands where the generated entry mounts the app's routes,
  and never hands it a control plane's call (`/internal/*`). It reads the node from the router's
  verified assertion, and hands the routes facet the request with that node in `x-substrat-routes-node`
  and without the platform's `x-substrat-*` headers, but the request id and the geography: the
  router's assertion carries the secret it is checked with. The body is not copied, so an upload is
  held once: it streams to the facet, and an answer marked `x-substrat-routes-unmatched` hands it back
  unread as its own body, which the request carries on to the platform's own routes. An app can change
  that body and gains nothing by it, since its routes already act as the caller through the door. Any
  other answer is the route's, and of the platform's response headers it keeps only the two drain kicks
  `stub(c)` flags.
- `RoutesDoorCalls` (`./routes-door`) is what the door handle answers. A route sends the request's facts
  (URL, method, headers) and the scope it names, never a tenant. The platform runs its real door on a
  request it makes from them, whose node `pinnedNodeFor` pins to the handle's tenant and the named
  scope: a header the routes send names no node, since the node is read from a map of the requests the
  handle made. Whether the scope is the tenant's is the host's to say, as for the live handle. Its
  calls are `scope` (the door's `scope(c)`, so a person arriving is admitted as today), `invoke`,
  `caller`, `subject` and `settings`. An answer is data; a refusal travels as `toWireFailure` with the
  HTTP status the door raised, and the stub's observers' notes (the drain kicks, the entity version, a
  replay) come back with the value.
- The rest of the door goes through the same handle as one `call(request, verb, args)`, on the same
  pinned request: `childScope` and `childInvoke` (`door.child`), `attachments` (one of the six file
  verbs), `storeCall`, `peerAs`, `service` and `serviceInvoke`, `services`, `servicePrincipals`,
  `inviteDesk` (the eight directory verbs and the five scope verbs the desk carries) and
  `grantDeclaredShape`, which the entry hands the handle where its app gives one and which is
  `unavailable` otherwise. A verb, a file verb or a desk verb the door has none of is refused before
  any door function runs. The directory a desk verb reaches is the handle's tenant's, as the door's
  `inviteDesk` opens it; the scope a directory verb names is the app's to say, as it is today.
- The door hooks (`me`, `inviteLinks.admits`, `ownerClaim.onClaimed`, `invites.send` and `cancel`) run
  in the routes facet: `routesDoorHooks` is what the entry spreads into its door where it names them
  today. Each asks the routes facet's `RoutesHooks` entrypoint for the stub's tenant (the adapter's
  `loadRoutesFacetHooks`, the same isolate `loadRoutesFacet` loads), handing it the scope the platform's
  door opened as an RPC target made for that call (`routesScopeTarget`), which the hook invokes back
  through. On the routes side `routesFacetHooks` serves the app's own hooks over it, and the adapter's
  `defineRoutesHooks` (from `./routes-facet`) is the entrypoint. A hook the app does not name answers as
  the door does without one, and a refusal travels both ways with its code.
- The adapter's `defineRoutesDoor` is the handle's entrypoint, RPC, its props pinning the tenant, bound
  as `SUBSTRAT_DOOR` beside `SUBSTRAT_LIVE` by `loadRoutesFacet`.
- `routesThrough` and `routesFacetApp` (`./routes-facet`, no host, no door, nothing of
  `cloudflare:workers`) are the routes side: the whole `door` (`scope`, `child`, `attachments`,
  `storeCall`, `peerAs`, `caller`, `subject`, `service`, `services`, `servicePrincipals`, `settings`,
  `liveReads` and `inviteDesk`), `grantDeclaredShape`, `stub` flagged as the entry's is, and `nodeFor`
  reading the dispatcher's node. The app's
  routes module is mounted over them, a request none of its routes matches answers `404` marked
  unmatched, and a throw answers its problem document.

Shown in node (`vertical-host/test/routes-facet.test.ts`): through the dispatcher, a route reads the
routed node and the caller, invokes as the caller on the pinned tenant with the drain kick flagged on
its answer, reads the settings, and gets a `401` for nobody and the operation's refusal as it was
raised; another of the platform's response headers is dropped, a request no route matched reaches the
platform's route with its body, a body a route reads is sent once with no copy, a control plane's call
never reaches the app's routes, a forged tenant in the routes' facts names nothing, and a request that
did not come through the dispatcher is `503`. Over a recording door
(`vertical-host/test/routes-door-rest.test.ts`), each of the rest reaches the door function it names on
the handle's tenant whatever tenant the routes assert, a door refusal answers with its code, an unknown
verb reaches nothing, and the hooks run on the stub's tenant and invoke back through the scope they are
handed. In local workerd, the door handle answers RPC from the loaded routes for the tenant its props
pin, whatever tenant the routes name, `call` included, and the platform calls the loaded isolate's
`RoutesHooks`, whose `me` invokes back through the RPC target it was handed.

Shown in local workerd (`scope-facets/routes-isolate.test.ts`): the fixture's main module loads an app's
routes facet, bundled as a release would carry it, with no network. Through the handle a live read
reaches the scope's supervisor. The reader gets the scope's pushes, its `ping` is answered, a second
socket goes through the same cached isolate, and both close. Another tenant's scope is `404` whatever
tenant the routes name. The same `101` returned from an RPC method is refused.

**The upload, behind its switch.** A release whose scopes are supervised may carry its routes as a Text
module (`substrat-routes-facet.txt`). The control plane takes one only with its own switch on
(`routesFacets`, the `ROUTES_FACETS` var, set in no environment), lists `routes-facet` in its features
then, and refuses one beside unsupervised scopes, from an adapter that registers no routes door, or
declaring `disable_ctx_exports` or `disallow_importable_env`, which take away the module's loopback handles
and the env its hooks loader reads
(`platformRoutesFacetDecision`, read again on every later upload of the version). For such a release the
uploader puts the platform's routes module (`substrat-platform-routes.js`, built by
`tools/platform-entry-emit.mts` from adapter-cloudflare's `supplied-routes.ts`, 9 KB) between the
platform entry and the app's entry:

- For every request but the control plane's and the door's it reads the routed node with the same `readRoutedNode`
  check the platform entry makes, before any of the app's code runs, and hands the request to the routes
  facet with contracts' `dispatchToRoutesFacet` (the core vertical-host's `routesFacetDispatch` runs
  too). The facet is loaded through the scope facet's loader under (the version, the tenant, the app,
  from the platform's `SUBSTRAT_VERSION_ID` and `SUBSTRAT_VERTICAL`), under the release's own
  compatibility, with no network and no binding but the two handles.
- An answer marked unmatched goes on to the app's entry with its body, and so does a request no router
  asserted or whose assertion does not hold, which the entry answers as it does today. When the body
  came back, the request handed on is a new one, and it keeps what the platform entry recorded of the
  one it stands for: the invocation stamp, so the app's own log writes no second line, and the caller
  the wire gate verified (`ROUTES_CARRIED_REQUEST_RECORDS`).
- The door's own paths (`ROUTES_DOOR_PATHS` in contracts: sign-in, `/api/me`, the owner claim, invites,
  unbinding, files) go to the app's entry unasked, whatever the method, because the generated entry
  mounts the door ahead of the app's routes; a route that would match one never sees it. vertical-host's
  suite holds the list equal to what a door with every option mounts.
- The handles are the module's own entrypoints (`SubstratRoutesLive`, `SubstratRoutesDoor`), so their
  props are the platform's. They forward to the handle classes the app's entry registers
  (`registerRoutesDoor`), as the supplied broker forwards to the broker the entry registered; an entry
  that registers none has its routes refused. **That registration is a temporary bridge**: the door is
  built by the app's entry, in the script, so the platform reaches it through a `Symbol.for` key the
  entry writes. It goes when the script's host is built from the version's declarations and the
  platform builds the door itself.
- The door hooks reach the same isolate through the loader the module publishes
  (`routesFacetHooksFrom`), over the script's own env and loopback exports.

Shown on workerd as uploaded (`control-plane-api/test/platform-entry.workerd.test.ts`): a routed request
reaches the route with the asserted node, without the router's header, a door pinned to the asserted
tenant, no network and no binding but the handles, and a platform header the route sets does not come
back out; an unmatched request reaches the app's entry with its body and the platform's stamp, written
as one invocation line; the control plane's path, the door's paths though a route claims them, an
unrouted request and a forged assertion never reach the routes; a door hook in the routes isolate
invokes back through the scope it is handed. What still runs in the script's isolate is the app's own
entry, which builds the door: until the script's host is built from the version's declarations, the
app's code is still evaluated there.

**The entry, split.** An app opts in with `substrat.entry.routesFacet: true`, which `substrat entry`
reads only beside supervised scopes and declared `routes`. `renderEntry` (`supervisor.routesFacet`) then
writes an entry that:

- imports no routes module. The release carries the routes as the routes facet: `renderRoutesFacet`'s
  module, the routes module mounted over vertical-host's `routesFacetApp` and the door module's hooks
  as `RoutesHooks`, bundled by the CLI's `bundleRoutesFacet` from the versions the app pins.
- exports the two handle classes (`RoutesLiveDoor`, `RoutesDoorHandle`) and registers them, and builds
  its door over `pinnedNodeFor`, so the door the handle answers through reads the node the handle pinned.
- hands its door the door module's data and runs each hook the module names in the facet
  (`bridgedDoorOptions` over `routesDoorHooks`). Any other code in the door module would run in the
  script, so it is refused as the worker starts, and `storeCalls` is the entry's own to write.
- asks the facet, behind the door and ahead of the declared operations as `mountRoutes` stood, when no
  platform routes module stands in front of it, as in a local run: through
  the same loader, from the `ROUTES_FACET` text `substrat serve` binds (`localRoutesFacet`, over the
  script's own env and loopback exports). Deployed, the platform's routes module has dispatched before
  the entry is asked, and the entry tells the two apart by the hooks the module publishes.
- types the routes against `EntryRoutes`, the routes side's `door`, `stub`, `nodeFor` and
  `grantDeclaredShape`, and `RoutesEnv`, the two handles: a route reading one of the script's bindings
  (manyfold's reads `AUTH`) does not compile, and has to go through the door instead.

A refusal the facet answers carries the path it answers for and the request's id, as the script's
`problemResponse` does: the dispatcher hands the facet the id, the router's or the one the entry's log
line minted.

A release of such an entry carries the facet as `substrat-routes-facet.txt`, only to a plane that lists
`routes-facet` (`assertPlaneShipsRoutesFacet`). `substrat push --check` refuses it, and so does a
platform build not told the plane ships it (`entryVerdict`'s `routesFacets`). The builder tells it so
only where its own `ROUTES_FACETS` is on beside its `SCOPE_FACETS`, and that switch is set in no
environment. The control plane judges the release again at upload behind its own switch of that name. The entry is generated, so every push holds it to what `renderEntry` renders from the
declaration: an entry that imports the routes after all is a drifted entry, refused as one.

Shown in local workerd (`demos/todo/test/workerd/supervised.test.ts`): Todo's own declaration rendered
with `routesFacet`, its routes facet as the CLI packages it. Todo's export route answers from the facet,
through the door handle on the pinned node, with the same status and document as the entry that mounts
it in the script; a request no route matched reaches the entry; an unrouted request and a forged
assertion are refused as the entry refuses them. Tock declares it, with the platform's host, and is pushed
nowhere (below). Where every scope runs as a
facet too, the entry imports none of the provision module, the operations or the door module (below).

**The way out, and the isolation as uploaded.** The routes have no network unless the deployment points
its facets at the platform's egress gate (`SUBSTRAT_FACET_EGRESS=gate`, with the gate bound as
`SUBSTRAT_EGRESS_GATE`: the switch a supervisor reads for its scope facet, off in every environment).
Then the routes facet's `globalOutbound` is the platform routes module's own exit (`SubstratRoutesEgress`),
whose props pin the asserted tenant. It writes that tenant into every call as the claimed tenant, over
whatever the routes wrote, and hands the call to the gate; with no gate bound it sends nothing. The routes'
env holds neither the gate nor the switch, so on a call the routes make the exit is the only writer of the
claim.

Shown on workerd as uploaded (`control-plane-api/test/platform-entry.workerd.test.ts`), with the gate as
the platform packages it (`PLATFORM_EGRESS_GATE_SOURCE`) in a worker of its own, bound with the props an
upload gives it: two tenants' routes run in an isolate each, so state one tenant's request leaves is not
seen by the other's; the routes' env and the ambient `env` they can import hold the two handles alone; a
door call naming another tenant answers as the asserted one; a call out reaches the gate and never the
script's own network, and the gate's line names the asserted tenant, claimed, where the routes wrote
another; an undeclared host and an address are refused at the gate with nothing sent. With the switch off
the routes have no network at all (the section above). Through a real scope, another tenant's scope is
`404` whatever tenant the routes name (`scope-facets/routes-isolate.test.ts`).

What this does not yet show: that no code the app wrote runs in the script. Such an entry imports none of
the app's modules any more (below), but the app still supplies the entry file and the packages it is built
from, so code there can reach the gate's binding and name any tenant of its own app. So the gate still judges by its static props alone and bills the app, never the
claimed tenant (the target's egress gate row), until the script's host is built from the version's declarations.

**A module as data.** The registration the script's host takes without the module's code is built in
the kernel. `moduleDeclarationOf` turns a module's registration into one JSON value: its manifest and
migrations, which operations, consumers, imports, withheld handlers and predicates it has, its jobs
without their payload schemas, whether it has its own erasure step, and what the host reads off its
bound operations (which take an input, the declared surface the trash refusal is derived from, the
concurrency map, the opt-outs, the queries, the checks and the process each operation waits for).
What only the code can show is refused there: an `operations` the binder did not make, a misdeclared
erasure, a purge whose input is not its one strict field. `moduleDeclaration` is the parse it is read
back with, and `declaredModuleRegistration` the registration made from it, in which every handler,
input, consumer, import, withheld handler, predicate, erasure step and job payload refuses, naming the
facet. Held in workerd (`adapter-cloudflare/test/declared-modules.test.ts`): every contract fixture
module, registered from its declaration as JSON, leaves `CloudflareScopeHost` the registries its code
leaves, and the declaration round-trips. A declaration also carries the payloads the module states for
the messages it sends and receives, as JSON Schema, so the event contract `/api/docs` offers reads the
same from a declared registration as from the code.

**The entry holding the declarations.** An app's declarations are every module's beside the rest of
its permission surface (roles, entity grants, scope types, stores, keys), its `envSpec` and its
service roles: `appDeclarationsOf` makes them, `declaredApp` reads them back, re-running
`definePermissions` over the declared modules. Where every scope runs as a facet and so do the routes
(`scopes: "supervised"` with `routesFacet`), `substrat entry` has the kernel the app pins make them and
`renderEntry` writes them into the entry, which builds `MODULES`, `ROLES` and `permissions` from them
and imports no provision module. `new-supervised` keeps the import: its object class runs the modules
in the script. Todo's entry rendered so runs in local workerd: a scope provisioned through it, served
from a host holding only the declarations, and a person's erasure through its platform surface
(`demos/todo/test/workerd/supervised.test.ts`).

**The operations as data.** Such an entry holds the app's operations and its API document as data too.
What `mountOperations` reads off an operation's schemas, it reads once, when the entry is rendered, with
the same functions it reads the code with (`routeFactsOf`, `mcpToolsOf`, `answerSchemaOf` and the
derived document, in vertical-host): each route, the literals it pins, how each query field is typed,
which fields a query repeats, whether the operation takes input and how its answer is walked for field
coverage, beside the MCP tools, each read's answer schema and the document (the app's `API_DOCUMENT`, or
the one the operations derive). `operationSurfaceOf` makes that one JSON value, `substrat entry` has the
vertical-host the app pins make it, and the entry mounts the routes, the reads batch, the tools and the
reference from it (`readOperationSurface`), importing neither the model nor the document module. The
schemas are not rebuilt from JSON Schema, which does not round-trip, and nothing needs them in the
script: the input is parsed by the scope's host, in the facet. An output no document can state (a
transform) is refused when the entry is rendered, where the code would fail at the first request for the
document. Shown in vertical-host (`test/operation-surface.test.ts`: a mount over the code and one over its
surface, after a JSON round trip, answer every request the same and ask the scope the same) and with
Todo in local workerd: its entry rendered so imports none of Todo's spec, and each of its
operation routes, the reads batch, the reference and the MCP endpoint answers as the entry that imports
the code (`demos/todo/test/workerd/supervised.test.ts`).

**The door module as data.** Such an entry holds the door module's options as data as well. The module is
mostly data already (the roles an invite may name, whether a tenant holds several sites, the members
section's roles), and its code is the five hooks the routes facet runs (`me`, `inviteLinks.admits`,
`ownerClaim.onClaimed`, `invites.send` and `cancel`), any other function being refused there. So
`doorDeclarationOf` (vertical-host) writes the options as one JSON value with a marker where each hook
stands, refusing any other function and anything JSON does not carry as it is; `substrat entry` has the
vertical-host the app pins make it; and the entry reads it back (`readDoorDeclaration`, which refuses a
marker where no hook goes) and hands it to `bridgedDoorOptions`, which puts the routes facet's bridge where
each marker is. The routes facet still imports the module and runs the hooks from it. Shown in vertical-host
(`test/door-declaration.test.ts`: the door bridged from the JSON is the one bridged from the module) and
with Manyfold in local workerd, whose door module declares sites, an invite link's hook, `me` and member
roles: its entry rendered so imports none of Manyfold's door module, and the member reads and writes
answer as through the entry that runs the module in the script, the roles from the data
(`demos/manyfold/test/workerd-supervised/`). A host module (`configureHost`) is refused in such an entry:
it is code run on every host the script builds.

**The world as data.** Such an entry holds the world module as data too, the last of the app's modules it
imported. A world is its cast, which is data, and an optional `build`, which is code: it makes the records
the cast starts with, invoking operations as each persona and granting each a declared shape. So
`worldDeclarationOf` (vertical-host) writes the cast and whether there is a `build` as one JSON value,
refusing code anywhere else and any field a persona does not have; `substrat entry` has the vertical-host the
app pins make it; and the entry hands its door the cast (`readWorldDeclaration`) and, where there is a
`build`, the routes facet's in its place (`worldBuild`, made by `routesWorldBuild`). When the platform seats
the world in a clean-room preview, the script seats the personas as before, and `build` runs in the routes
facet of the tenant the platform's call names, handed the world as an RPC target made for that build
(adapter-cloudflare's `routesWorldTarget`) whose two calls, an invoke as a seated persona and a grant between
two of them, are the kernel's own builder in the script, which refuses a persona it did not seat. The target
acts only while the build runs: once it has settled, answered, thrown or past its time (`WORLD_BUILD_TIMEOUT_MS`,
60 s), every call on it is refused, a target the routes kept included. The routes facet imports the world
module and serves `build` from its `RoutesHooks` entrypoint (`worldBuild`), and a facet with no build where the
declaration says there is one fails the seating. Only a facet beside `scopes: "supervised"` carries the world
module: `new-supervised` runs it in the script. Shown in
vertical-host (`test/world-declaration.test.ts`: seating through the bridge makes the calls the module makes in
the script, and a refusal comes back with its code), across the loader in local workerd
(`scope-facets/routes-isolate.test.ts`), and with Todo in local workerd: its entry rendered so imports none of
Todo's modules, and a world seated through it leaves each persona joined, as itself, under its world name
(`demos/todo/test/workerd/supervised.test.ts`). Manyfold's entry rendered the same way imports none of its
modules either (`demos/manyfold/vitest.supervised.config.ts`).

A build that does not finish is not left reading as done, on either path (in the script or in the routes
facet). The people are seated before the build, so a scope where a build threw or ran past its time holds
part of the world while a later seating, which reads the people's roles, would take it as built; and a build
is not idempotent. So the door answers such a seating with a 409 `conflict` whose reason is contracts'
`WORLD_BUILD_FAILED`, and asked to build where the world's people already hold a role (an earlier attempt
whose answer was lost, retried), it refuses with the same reason rather than build again. The control plane
does not retry that refusal: it suspends the preview, so nothing serves it, expires it, so the sweep reaps it
if no push comes, and fails the push saying the next one replaces it with an empty preview, which the next
create does, a preview that is not active being stale. A fresh preview whose seeding fails for any other
reason is discarded the same way, since it holds nothing but what that seating put there. A named
environment is never suspended or expired for its sample world, since its data is the point of it and may
hold a person's work: the push fails saying the environment keeps serving with its data kept, and that a later
push builds the world only where none of its people holds a role yet. Only an operator's suspension holds an
environment's pushes off, and no push reaps one. A
suspension that fails is said as such, with the delete to run, never as a preview that serves nobody. A
call through the world target already in flight when the build ends may still commit in the scope: refusing
its effect there would need a marker the scope stores, and it is not needed, because the scope it lands in
is the one being discarded. Shown in vertical-host (`test/worker-door.test.ts`, `test/surface.test.ts`) and
control-plane-api (`test/preview-auth.test.ts`).

**A world build the scope remembers** ([CHECKPOINT]). Two cases used to read an unfinished world as built,
both from a seating the platform sends with `build: false` where the door builds itself: a retry on a reused
preview after a lost answer (an isolate reset under a heavy build, a dropped connection), which found the
people seated and skipped the build; and two pushes to one tag at once, the second finding the first one's
people seated while its build still ran. The seated roles were the door's only signal, and they are written
before the build. So the scope now keeps one more value: the `_substrat_meta` key `world_build`, holding the
instant a build began. The door opens it before anyone is seated (`openWorldBuildLocal`, a check and a write
in one transaction, so two seatings never both build) and closes it once the build has completed
(`closeWorldBuildLocal`, only the build that opened it). Every seating reads it first: an open build younger
than `WORLD_BUILD_RUNNING_MS` (five minutes, past the routes facet's one-minute bound, with room for a build
in the script) is refused as `WORLD_BUILD_RUNNING`, which the control plane answers by failing the push with
nothing discarded; an older one is a build that never finished, refused as `WORLD_BUILD_FAILED`. What the
control plane does with that depends on whose data the scope holds. An unnamed clean-room preview holds only
the world, so it is discarded and the next push starts empty. A named environment may hold a person's work,
so it is never suspended or expired for its world: the push is refused, the environment keeps serving, and the
refusal names the way past that keeps every record, a push with `keepWorld` (`substrat preview create --tag
<name> --keep-world`), which closes the open build by its own instant, builds nothing and seats the people
again (a build still within its bound is refused as running even so). It keeps only what a build left. A new
scope is built as any is, and the control plane does not send it to one. On a scope that is not new with no
build open there is nothing to keep, so the seating is refused (`WORLD_BUILD_NONE`) before anything is seated,
built or changed: a scope that was never seeded, such as a named environment holding a person's work, is
never seeded by it, and the push says so. A build open with none of the world's people seated never reached the world's records, since a seating
seats everyone before it builds, so `keepWorld` there builds the world under a key of its own rather than seat
people over an unbuilt one. A deployment from before it refuses the field before it seats anyone, and the
push says which `@substrat-run/vertical-host` release takes it. The close is tried three times by the same instant (`WORLD_BUILD_CLOSE_DELAYS_MS`), so a
completed build rarely leaves the key open; past the last try the seating answers `unavailable`. After the
open, the door reads the roles again: a push whose open came after a racing push had opened, built and closed
finds that push's people seated, closes what it opened, and only seats them. And people found seated are read as
built only once the marker is read again after them and found closed: a push that opened a build and
seated its people between this seating's first read and its read of the roles is still building, so this
seating is refused as running. The key is the scope's data,
not its store's bookkeeping: it advances the write revision and a carry takes it to the next script, where
the next push's door reads it. Module code may read it through `ctx.sql`, as it may any spine table, and never
write it: `ctx.sql` refuses a write to `_substrat_*`, so only the door's three verbs change it.

- *Asked to build where people are seated and no build is open*: on a host with the verbs the door only
  seats them, since a build completed there and building again would duplicate it. This is the safe side:
  it never builds twice, and the only way to that state is a build that recorded its end.
- *Without the key*, as every scope seeded before it is, a scope reads as no build open, and is read by the
  rule above: seated people mean built, nobody seated means build.
- *A host without the verbs* (an older adapter) has only the roles, so a seating asked to build over seated
  people is refused as `WORLD_BUILD_FAILED`, the most they can say; an older door ignores the key.
- *The build in the script has no bound of its own*: the routes facet's has a minute, but a build the door
  runs in its own isolate runs until it ends or the isolate goes. One running past `WORLD_BUILD_RUNNING_MS`
  is read by the next seating as never finished, though it may still complete.
- *The way back*: nothing to migrate, since the key needs no table. Reverting the code leaves at most one key
  in a seeded scope, which nothing else reads, and a reap takes it with the preview.
- *Costs*: a build whose close failed all three tries, or whose isolate was cancelled, leaves the key open:
  past the bound an unnamed preview is discarded, and a named environment refuses pushes until one carries
  `keepWorld`. The builder studio sends none: its `studio` preview is unnamed and expiring, so a build that
  did not finish there is discarded and its next push starts empty. A push racing a build fails and is made again.

**The host as data.** `@substrat-run/platform-host`'s `definePlatformHost` is that entry as one function: it reads
the app's declarations, operations, door options and world, with the entry declaration's facts, as one JSON value
(contracts' `platformHostData`, made by model-emit's `platformHostDataOf` from the same declaration `renderEntry`
renders, and refused for any entry that is not such a one), and builds the scope supervisor, the sweeper, the
identity directory, the routes handles and the app at run time. Shown with Todo in local workerd
(`demos/todo/test/workerd/supervised.test.ts`, at `https://host.test`): provisioned through the host's own platform
surface, every operation route, the reads batch, the reference, the MCP tools, `/api/me`, Todo's own route through
the host's door handle, an unmatched, an unrouted and a forged request and an unimplemented platform verb answer
exactly as the rendered entry does, and Todo's world is seated and built through the host's handles.

**The host as the main module.** It is published prebuilt (`dist/platform-host.js`, one deterministic module), and
the platform knows a build only by the sha256 of those bytes, `trusted` or `revoked`, in contracts'
`PLATFORM_HOST_BUILDS`. An app opts in with `substrat.entry.platformHost: true`, beside `scopes: "supervised"`,
`broker: "supervised"` and `routesFacet`: `substrat push` then ships, in place of its worker build, the host the app pins
(`substrat-platform-host.js`) and the app's data (`substrat-platform-host-data.txt`, a Text module, made by the
pinned model-emit from the declaration `substrat entry` renders), beside the three facets, and only to a plane that
lists `platform-host`. The uploader takes such a release behind its own switch (`PLATFORM_HOST=on`, set in no
environment): `platformHostDecision` refuses one whose entry is not the host, that carries any script of its own
beside it, whose data is missing or of another version, or whose scopes or routes are not in their facets, or that does not declare its
delivery broker, and names the build by its digest and what this deployment's table says of it. The broker is asked for
twice, in the host's data and as the broker facet's module, so neither says what the other does not: the host registers a
broker only where its data declares one, while its file always carries the key the platform supplies its broker class by, and
that class with nothing registered behind it would answer no message. So the setting that
opens the broker's facet for the app (`BROKER_FACETS`) is opened before its push onto the host, also for an app that was never
pushed, and an app whose brokers are objects moves them first (below). `PLATFORM_HOST` is not turned on on a control plane
older than this rule. Read from the bundle, so every later
upload gives the same answer, with nothing stored. A platform build builds such a release only where the builder's
`PLATFORM_HOST` is on beside its `ROUTES_FACETS` and `SCOPE_FACETS` (`entryVerdict`'s `platformHost`), and that
switch is set in no environment either. A build told only that the plane ships the routes facet still refuses a
release on the host. Its startup is measured as it ships: `buildRelease` imports the host beside the app's data
(the measure loads a `.txt` import as workerd loads a Text module), which builds the app at module scope, so the
number is what Cloudflare's validation 10021 judges; and `lint:worker-startup` holds Tock's release on the host to
a budget (21.5 MB on the heap and a 5.0 MB script when the row was added, budgets 40 and 8). Held as uploaded in workerd (`platform-host/test/uploaded.test.ts`):
the published bytes behind the platform's entry and routes module, the data read, a routed request handed to the
app's routes.

**The mark, and who calls** (D-91, broker RFC §6.4). For such a release on a build its table trusts, the uploader
adds `isolated: true` and the build's digest to the egress gate binding's props, and for no other. The platform's
exits name the caller on every call they hand the gate: the scope facet's the tenant and scope its supervisor pinned,
the routes' the asserted tenant and scope, the routes isolate being one per scope while the gate is on, so an install
and a fork of one tenant never share one. The fence, behind `GATED_FENCE=on`, reads the build's state again at every
call (a revoked build's calls are refused, and those of one before `EGRESS_GATE_HOST_FLOOR`, the
first whose scopes each have an isolate of their own; an unknown build is no mark), takes only which scope from the caller, and
asks the directory whose scope it is, whether it is active and whether it is the install. Injection follows that
confirmed caller alone. Held on workerd through the real exit, gate and fence
(`apps/vertical-egress/test/gate-attest.workerd.test.ts`).

**Not while a broker is an object.** The host registers the supervised broker alone, which refuses an object holding
a broker's rows. So where a promote, a release into an earlier major or an environment's serve would put a
version on the host onto a script that runs the platform's broker, the control plane first asks the broker of
each team with a scope on that script which form it has (and so for an app's own version that ships the
broker's facet and no object form, which serves no broker as an object either), and refuses while one is an object, is being moved or
does not say (409, `object_brokers_left`, no override, `object-brokers-left.ts`), with how many and nothing
written. A scope the directory places on no script refuses too, since its team's broker may be there. Not asked where the script's own version is on the host, or ships the broker's facet without the
object form beside it (§8). A broker tells its form through the read staff make before they move one
(`/internal/broker/move`). A script from before that read answers that it knows no such address, which counts as
not said, so until a script has the read every such version is refused there. A broker of a team
whose every scope of the app is reaped is not asked for: nothing is left to deliver to.

**An app whose installs were moved.** Its script binds both scope classes until it is turned to the end form (§7),
and the host is refused there (`facet_scopes_need_class`): on such a script `ScopeDO` is where the scopes were moved
out of, and the host's class of that name would mark each of those objects as its own, so the version with both forms
could not find its facets through them again. Once the script's record says `supervised`, and only then, it takes a
version on the host. One function answers that at every door (`hostOnTurned`, `host-on-turned.ts`): a promote, a
release into an earlier major, an environment's serve, a move between majors, and the upload itself. It judges the host
by its digest: a trusted build of `MOVED_APP_HOST_FLOOR` (0.314.0) or later, the first that exports the supervisor as
`SupervisedScopeDO` too. A script whose record names a scope in `left` (§7) takes no host: the second copy in that
scope's old object would be out of reach of whoever has to clear it. A build that was revoked, or that a
risen floor left behind, is refused to a new version, and still taken when the version the script runs is uploaded
again, for its keys or a store. Every other version with `SCOPE` over `ScopeDO` alone stays refused, before the turn and
after it. The upload binds `SCOPE` to `SupervisedScopeDO`, so each scope is found in the facet it has, and the platform
puts a class of its own in the place of the host's `ScopeDO`, which answers no call and writes nothing: a late
alarm on an object a scope was moved out of changes nothing in it. An app that has kept data in a class of its own
is refused before its channel moves, since the host exports no such class.

The way back is through the version with both forms: promote it onto the turned script, and then take the script back
(§7). From the host itself that is refused, since the host has no object form. The version the script ran before its first
host is named on the script's record (`wayBack`), and the retention keeps its archive script while it stands there. A script
that runs the host is not turned either: that is refused before its record changes.

What §7 says of a script with a state holds here too: no control plane that can upload to it goes back to a release
from before that record, which would bind the object form again. A release that has the record and not this refuses the host.

Its teams' delivery brokers are moved first, while the script runs the version with both forms: the host serves them in
their facets alone, and moves none back.

Held in local workerd over one app all the way, its broker with what waited in it too
(`packages/adapter-cloudflare/facet-move-fixture/onto-host.test.ts`),
and through the routes in `packages/control-plane-api/test/host-on-turned.test.ts`. No app has taken this way yet.

**An app that declares it: Tock.** `demos/tock` declares `scopes: "supervised"`, `broker: "supervised"`, `routesFacet` and `platformHost`,
so its entry imports none of its modules and its own routes (`src/entry-routes.ts`) are compiled against the
facet's `RoutesEnv`, which holds the two handles and nothing else. Tock has no deploy workflow and is pushed nowhere,
so the declaration changes no deployed app. `demos/tock/test/hosted.test.ts` holds it as the uploader ships it:
the release the CLI's `buildRelease` makes, the push route's six decisions over it, `withPlatformEntry`, and
workerd through Miniflare with the bindings an upload gives, including the attachment bucket the platform binds per
installed tenant. In it, Tock's delivery broker takes a message in its facet, its routes answer from theirs, a person signs in through the real round trip
at the dev issuer and claims the owner seat reserved for their address, and a chunked upload streams through the
host and the facet to Tock's route, which opens a run whose hash is the hash of the bytes sent. A session from one
install is refused at another. A routes facet that fails to load gets the platform's `500` problem document,
carrying none of the app's error text, while the door (`/api/auth/*`, `/api/me`) still answers. Before that suite,
the routes module let the facet's throw out of the script, and the runtime answered with its own exception page.
Live reads are not held there: Tock declares no live targets.

**What the routes cannot call.** A routes facet's env holds the door handle and the live handle, and its network is
none (the egress gate is off in every environment): there is no `CONTROL_PLANE_URL` in it, and a `fetch` is
refused by the runtime. The `@substrat-run/vertical-host` helpers for the platform's relay each make one `fetch`
to it, on the caller the egress proves, so in a routes facet they fail at the first request: `listBindings`,
`listOwnConnections`, `syncConnections`, `requestCheckout`, `listConnectLinks`, `mailInAddress`,
`presignSourceItem`, `processSourceItem`, `uploadSourceItem` and `bindConnectionOnEntity`, and the two mounts over
them, `mountSourceUpload` and `mountSourceItemOpen`, unless they are given a `relay` (below). What an
operation can do instead needs no route: a bind, unbind, revoke, connect-link revoke and a request to change the
mail-in address are intents (`requestConnectionBind` and the others in `@substrat-run/kernel`), and the proof
a source call redeems is minted in the scope (`ctx.sourceItems`); only the call that redeems it, and the reads, are
missing. `substrat push` (and `substrat serve`) refuse such a routes facet at build, naming the helper, the file and line and what to
use, when the app's own code names a helper whose route the bundle writes (a bundle that only carries the route, as a
dynamic import of the whole package does, passes) (`routes-facet-calls.ts` in the CLI, read from the route paths the bundle writes, which a minifier keeps); the
helpers say so themselves where they find no platform address. A call leaves that list when it has a way in the
facet.

The reads have one: `door.platform`, a group of calls on the door handle, answered in the script, which holds
`CONTROL_PLANE_URL` and makes the one `fetch` the app's own worker would (`routes-platform.ts` in `vertical-host`,
the only place the call is made). They are `listBindings`, `listOwnConnections`, `syncConnections`,
`requestCheckout`, `listConnectLinks`, `mailInAddress` and the source calls `presignSourceItem`,
`processSourceItem` and `uploadSourceItem` (one of its five steps): a fixed list, each with a strict schema, no path or URL
to name, and arguments bounded to 64 Ki characters, and 1 Mi characters (and a margin) for an upload step, whose completion may report 10 000 ETags; the bound counts characters of the JSON, not bytes. Only control
data crosses: the file's bytes go from the browser to the customer's own storage by the links the platform signs, never
through the host or the handle. The tenant is the handle's, pinned when the platform made it, and the
scope is the routed one; a call that names either is refused, not overridden. The handle sends no credential. The
platform takes the call from the caller the dispatch proves, as for an app's own worker, and an unproven one is
refused: the bindings relay, the connect-link list, the checkout and the sync each refuse a call with neither a
proven caller nor a credential, and the mail-in address reads only on a proven one. A host older than the verb
answers that the call is not available, so the group is additive. The mounts take the source calls as `relay`:
`mountSourceUpload(app, { …, relay: door.platform.uploadSourceItem })` and
`mountSourceItemOpen(app, { …, relay: door.platform.presignSourceItem })`; they answer a refusal in the
platform's code and reason alone, as from a worker, and a source call's refusal through the handle carries no detail text. A `Retry-After` survives the handle for a `rate_limited` refusal, the one code with a field for it; a `503`'s does not, and the caller sees the plain refusal.
A mount given neither `relay` nor `access` refuses when it is set up, so it fails as the app starts. One given an `access` that reads
`CONTROL_PLANE_URL` from a facet's env cannot be told from one on a worker, neither by the mount nor by the build check, so it
fails at the first request with the helper's own error ("none was given").
What is shown, and what is not: local workerd shows a call from the handle, with the script's outbound set as an
upload sets it and the real egress worker and relay caller check, arriving proven for the asserted tenant, scope
and app. An active sibling scope of the same tenant and app is admitted for a proven caller, by the relay's existing
policy; any other scope, another tenant's included, is refused (`apps/vertical-egress/test/relay-from-handle.workerd.test.ts`,
which answers its scope lookup for a sibling, another app's scope, an inactive one and an unknown one). It does not show
Cloudflare applying a dispatch's parameters to a fetch made inside a loopback entrypoint a facet called, which is
held in local workerd and not yet on a deployed dispatch; the same holds for `peerAs`.

The trusted table holds every build published from 0.287.0 on. The fixture to push is `examples/platform-host`
(one entity, three operations and four routes of its own: one answers the caller and the routed tenant and scope
from the routes facet, one reads the scope's mail-in address through `door.platform`, and two call outside, to a host it
declares and to one it does not, run through the gate and its fence in `apps/vertical-egress`), installed from npm like `examples/supervised-broker`; it runs as uploaded in local
workerd with the published 0.304.0 host, a trusted build. Before a TEST trial, these are still needed:

- An app on the host, pushed: the fixture above.
- The switches, all off today: `ROUTES_FACETS` and `PLATFORM_HOST` on the control plane, beside its
  `SCOPE_FACETS` and `BROKER_FACETS`, which must both open the app, and the same on the builder, since `substrat push` sends the source and the
  builder builds it. The control plane names the switches that are on with every request to the
  builder (`PLATFORM_SWITCHES_HEADER`), and the builder, when its own differ, refuses the build of an app that declares
  what the differing switch decides, and no other: `SCOPE_FACETS` for supervised scopes and a supervised broker,
  `ROUTES_FACETS` for the routes facet, `PLATFORM_HOST` for the platform's host. The operator's instruction is in
  the build's log line, and the app's author is told it is the platform's setting and not theirs. Any other build
  goes through as before, so a mistake in the settings stops no ordinary push. `SCOPE_FACETS` is compared one way
  only (the control plane open for the app built, the builder off), since a builder has long been set for it beside a plane that is
  not, and a supervised release it builds there is refused at upload by the plane all the same; the other two
  are compared both ways, since they were set in no environment before. For a call out to carry the mark: the app named in the control plane's
  `FACET_EGRESS_APPS` (the uploader then sets `SUBSTRAT_FACET_EGRESS=gate` on its script), and the fence's
  `GATED_FENCE=on`.
- Switching the fence on. `GATED_FENCE=on` is set in one step on both workers of the environment: the egress
  worker (`apps/vertical-egress`), which holds the calls, and the control plane (`apps/control-plane`), which tells a team whether its own list of outside hosts is in effect.
  It says so for an app named in `FACET_EGRESS_APPS` whose scripts were all uploaded on a trusted host build. Push an
  app again after naming it there, since the exit is set at the upload: until then its facets reach no network,
  while the answer already counts it. The version pushed must declare its outbound hosts (an empty list counts),
  or the upload is refused and the answer stays `none`.
  It is a secret on both workers (`wrangler secret put GATED_FENCE`), the egress worker first, in TEST and in
  production, so it goes on or off within a minute and needs no release. Neither config file states it; should one,
  `pnpm lint:wrangler-config` refuses it without the other. Off, an app behind the gate has its outside calls refused, not sent round it. A
  list a team saved before that day holds from the app's next call, so every team that keeps one is told first,
  with the date: the teams are those whose `tenants` row has an `egress_policies`.

## 10. The scope of a plugin inside its host app (D-84)

`definePluginScopeDO` (`packages/adapter-cloudflare/src/plugin-scope.ts`) stands in front of a plugin's facet as the
supervisor of §1 stands in front of an app's. **No deployed app defines it**: no release carries a plugin's code yet,
and nothing installs one.

- **It is a class of its own, and holds only what a plugin is lent.** There is no alarm, socket, broker, sweeper,
  directory or egress gate in it, whatever the app turns on. The facet has no network, its env is two constants, and a
  call carries no handle. So no clock runs a plugin's code, and what would need one (a schedule, a purge, a job that
  continues) does not run.
- **Which plugin a scope is for is a fact from its birth.** A provision records the plugin and its major
  (`<app>@<major>`) and the tenant in the object's own table, once. The same again changes nothing. Another plugin,
  another major or another tenant is refused. The facet's storage never holds the record.
- **The caller names the plugin.** `forPlugin('<app>@<major>')` on the app's scope host is a view whose every call goes
  to this class and names the plugin. The scope is never opened as one of the app's, and a name that is not the
  scope's own is refused. (A deployment's rewind holds are kept in one place for all its scopes, a plugin's too.) An object no provision reached is refused too.
- **It loads the plugin's code and no other.** A script publishes the plugins it carries on `globalThis`
  (`PLATFORM_PLUGINS_KEY`): for each name a version, a digest, a protocol number and the facet's text. The isolate id
  names the plugin, its version, the digest, the tenant and the app, so an update restarts the facet over the same rows.
  Its events carry the plugin's version.
- **Only data crosses** (`plugin-seam.ts`). The facet is asked over `fetch`, and answers text, which is read up to a limit
  and parsed: no function or stub. Of an invocation's answer, what would ask the host or the platform for
  work is left out.
- **A call has a time** (`PLUGIN_CALL_MS`). Past it the facet is ended with every call inside it, and the same object
  answers the next. The Worker Loader is also given a limit on processor time (`PLUGIN_CPU_MS`), which local workerd
  does not hold, so it is not proven yet.
- **The app's declarations stay the app's.** The view is a host with nothing registered. A provision or a reconcile
  seats none of the app's schedules or peers on a plugin's scope, its scope types judge nothing there, and the app's
  executors get none of the plugin's events.
- **It has one form.** Its standing reads `plugin`, or `none` where the scope is not this plugin's, and no move is asked of it.
- **Without the plugin's code the scope is shut and keeps its data.** So is one whose plugin was packaged for another
  protocol: it is packaged again. `pluginStateLocal` says which. Its deletion still works, since it runs
  no plugin code; an export and an erasure need the code.

`scope-facets/plugin-scope.test.ts` holds these. `demos/todo/test/workerd-plugin-releases/` runs `demos/notes` in Todo's
own script under the class, its facet from an older release and then from this one. Nothing here has run on the edge.
