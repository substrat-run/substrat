---
status: built
layer: plan
description: Run a version against a copy of the data.
---

# RFC: preview & snapshots — run a version against a copy of the data

> **Target architecture — this document describes today's shape.** The target changes the singleton
> directory this document places its data operations beside
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)), and the credential
> its internal calls carry
> ([target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)). A
> preview is still never an end of an edge between apps
> ([target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)).
> A preview becomes one kind of environment of an app, beside production
> ([target §9](../target-architecture.md#9-versions-and-releases)).
> Whether each change is decided, and how much of it is built, is in
> [target-architecture.md](../target-architecture.md) and only there. A marker below stands at each
> place this document describes something the target replaces.

**Status:** **built** — per-PR previews ship (D-43); `substrat preview`. **Depends on:** [builder-plane.md](./builder/plane.md) (versions,
channels, promote), [control-plane.md](./control-plane.md) §4.7 (the router, hostname
bindings), [kernel-design.md](./kernel-design.md) (the scope-host contract, both adapters).

## 1. Problem

We can ship a new version of an app, but the only way to see it run is to promote it onto
a live tenant scope — against that tenant's real, forward-only data. There's no "run version
B against a copy of prod and see what happens," which is exactly what you want before a
promotion whose **migrations** changed. Neon/PlanetScale/Vercel all offer a shape of this;
none of them run *your* code against the branch. We can, because the scope-host contract
already runs identical module code on two adapters.

## 2. The model: an instance = (scope) × (version)

Two independent things meet at every reachable URL:

- **Scope = data + a migration frontier.** One `ScopeDO`, its SQLite migrated to some point.
- **Version = code + migration expectations.** An immutable admitted build (`vertical_versions`:
  `deployment_ref`, `permission_digest`, `migration_digest`).

`bindScopeVersion(scope, version)` pairs them; the router resolves `hostname → scope → its
bound version → deployment_ref`. So "keep version X available against a snapshot of prod
data" is just: **a forked scope, bound to version X, with a hostname pointing at the pair.**

Everything reachable is one point in a 2-D grid:

| | prod code | preview/new version | old version |
|---|---|---|---|
| **live prod data** | the app URL | only if migration-compatible (code-only canary) | only if migration-compatible |
| **forked snapshot** | — | preview-on-real-data | frozen "v2 as it was" |
| **empty/seed data** | — | clean-room preview | demo of an old build |

## 3. The one primitive: `exportScope`, two sinks

One read op — call it `exportScope(scopeId) → portable dump` — with the destination varying:

| sink | result |
|---|---|
| a new `ScopeDO` | server-side preview scope + a preview URL |
| a local `${tenantId}__${scopeId}.sqlite` | a laptop dev environment (adapter-sqlite already stores scopes exactly this way) |

Two adapter implementations behind one interface, mirroring the whole platform:

- **adapter-sqlite** (dev / CI / self-host): the scope *is* a file, so a fork is `VACUUM INTO`
  or the online backup API — one consistent, cheap operation.
- **adapter-cloudflare** (prod): no file handle — Cloudflare seals the DO's SQLite behind the
  storage engine — so the export is a **logical** copy (stream the tables out through
  `ctx.storage.sql`).

  "Tractable because a scope is single-tenant-small", as this section first said, did not hold.
  A hosted production scope crossed 32 MiB in 2026-10, and a whole dump stopped fitting through
  a Durable Object RPC (32 MiB per message) and the two isolates it crossed (128 MB each). Since
  #2450, a move between scripts runs in pages:
  - The source answers a page of about 4 MiB at a time (`exportDumpPage`).
  - The destination keeps each page in its own staging tables (`stageDumpPage`).
  - One commit loads from the stage, in the single transaction a whole restore runs
    (`commitStagedDumpChecked`).
  - The control plane holds one page at a time (`transferScope`).

  "*Clean* because the DO is single-threaded" now holds per page only, since each page is read
  in one turn. A busy source does not need a quiet moment (#2450, step 3). The first page opens a
  capture under the stage's id, and from that turn the source logs which rows it writes. Once
  every page is staged, the copy reads those rows as they are now in change batches and stages
  each one after the pages, until a final batch is read in the same turn as the log ran empty. The
  copy is true at that batch's moment, and the carry's later fences count from it. A source that
  writes faster than a batch carries (2,000 rows or 4 MiB) would never run its log empty, so after
  ten batches it sets the changed rows aside in one turn, a **cut**, and answers the batches left
  from there. The copy is then true at the cut's moment, whatever is written after it. The cut is
  the longest turn a copy takes in the source: about 0.4 s for 57 MiB of changed rows on a laptop,
  against at most 21 ms for a page. It uses that much storage until the copy ends. The final batch
  ends the capture. A copy that stops before it gets there (failed, cancelled, superseded or
  restarted) ends its capture beside the stage it discards, and a capture nobody reads expires.

  A copy falls back to a quiet moment when the source cannot capture: an older deployment, one
  that does not echo `captured` on its page (its capture is ended anyway), or a table with a
  unique index whose text it cannot read (the capture's opening is refused). Up to
  adapter-cloudflare 0.278.0 every unique index on an expression was such a table, and there was no
  cut. The source's half runs in the app's own code, so an app gets both when it is rebuilt. It
  also falls back when the destination cannot stage a change batch. At a quiet moment the pages
  are one consistent read only while the source's write revision stays where the first page read
  it. A copy is started again, and refused after three attempts, when the revision moves under a
  quiet-moment copy, or when a catch-up loses its capture (it expired, a migration moved the
  schema, a load replaced the store) or reads 50 batches
  that each found the source written again. A cut's batches do not count, so a cut of any size is read to its end. The refusal names
  which of these it was and what to do.

  A preview's copy that needs more than one page runs as a job (#2450, step 2):
  - The request reads and stages the first page and records the move in the copy ledger as
    before, then hands the rest to a Durable Object per job (`ScopeCopyJobDO`). It answers 202.
  - Each step of the job, one per alarm, renews the move's lease
    (`HostAdmin.renewScopeScriptCopy`) and then moves pages for up to 20 s. The ledger keeps
    naming a live move, so no sweep, reap or erasure can act on it while it runs. A step, and the
    wait before a retry, each stay inside a quarter of the lease. A job that passes six hours fails
    and stops renewing; a job that fails discards its stage. One still copying whose last step is
    more than a lease old, or that is more than a lease past its deadline, has lost its steps, and
    the next call that reads it fails it (`copyJobAt`).
  - The same create call, repeated, finds the job. While it copies, the call answers its progress.
    Once it is done, the call claims it (`CopyJobs.claim`, one call at a time), renews the lease and
    runs the in-request path's own restore and bind, with the fence counted from that renewal. A
    call that finds the job claimed answers its progress instead, and touches nothing. A carry's
    claim is held until its bind is over, so a newer push cannot start from the binding it
    replaces. The preview's deadline counts from the latest call, as every create's does: the
    calls during a copy keep it alive only while every entry of that move remains pending,
    unclaimed and inside its lease, and the deadline is still the one the call read; overlapping
    polls extend and audit it once. The expiry write and its admin row commit in one directory
    transaction; an audit insert failure leaves the prior deadline in place for a retry. The same
    directory rule covers a direct expiry change, a version bind (including a private promotion's
    scope rebind), a serving-reference move, and a provision receipt. A refused
    conditional write records no audit row. Copy backfill keeps its own transaction because its
    audit row carries the erasure epoch read in that unit. The finish
    applies the deadline again. A finish that fails,
    however it fails, settles the move and discards the stage it
    would have loaded, and a fork, like a carry, refuses a source that was carried away and wiped
    while it was read.
  - A refresh, a delete or a newer push to the preview cancels the job, settles its move
    `retained`, and discards its stage. The cancel stops a step still running and waits for it, so
    nothing the step does follows the settle or the reap. Each page call has a 60 s deadline
    (`PAGE_CALL_DEADLINE_MS`), so that wait is bounded. A newer push waits for a claimed job to be
    finished rather than tear it down. A refresh is held to the same rule as any create: it never
    stops a newer push's live copy, and one for an older version is refused as superseded.
  - A call that follows a 202 naming its own version is a poll (`poll: true`). A poll continues
    that copy and never starts one: it answers 202 while the copy runs, finishes it once it is
    done, answers the preview again if it already serves the poll's version, and otherwise refuses
    with 409 (the copy failed, a newer push or a refresh replaced it, or the preview was deleted).
    Only a new create starts a copy over, so an answer lost on the way back cannot. A call after a
    202 naming another push's copy is no poll: once that copy is finished, it starts its own.
  - Of two pushes to one preview, the newer is the one the registry recorded later. A create for
    an older version is refused (409, superseded) while a newer push's job is copying or being
    finished (`copyJobLive`: a job that failed, was cancelled or was left unfinished past its
    lease holds nothing off), and for 15 minutes after that push's last call: every call, a poll
    included, marks its push the newest of its preview for that long (`CopyJobs.markNewest`, kept
    under the preview's tag rather than its row). The mark covers the moments no job record names
    the newer push: when it has forgotten the fork job it replaces and is reaping that row to
    provision its own, and once its copy has landed and its job is forgotten. After that, an older
    version (a deliberate re-preview) is taken like any other create.
  - A copy's failure is answered with the status a refusal had, and with 409 naming the fault
    when the copy met a 5xx (its deadline, an end it could not reach, a load or a bind that failed
    while the job was finished): the copy is settled by then, and only a new create starts it over,
    so it is never a status a client retries as a gateway's. The fault still lands an ops-failure
    row.

  Only previews run this way; a rebind or adopt of a live scope still copies in its request, and
  catches up the same way. The self-host adapter has no capture, so a copy there is always read at
  a quiet moment.

  Every move between scripts pages, whether it runs in a request or as a job. That covers a preview
  push's carry, a fork, `scope bind`, the serving-pin repair, adopt and rebind onto a serving
  script, a kept copy restored forward, a backup, and the re-carry that repairs a bind whose
  destination an unfenced wipe overtook. That re-carry's destination is by construction a script
  built before the fenced wipe (#1722), and so before the stage. It takes the pages merged into
  one dump, the version-skew fallback, and only there.

  A script built before the fenced wipe is never wiped (#3230). A carry out of one, and a carry into
  one whose bind did not land, leave that copy `retained`: reached by reap and erasure, never swept.
  An unconditional wipe there could land after a rollback had made that script live again, and a
  push and a rollback across it then lost both copies. So every wipe a carry makes is fenced, and
  the re-carry is left for a tombstone that a control plane predating #3230 sends during a deploy's
  overlap. A carry whose bind landed never wipes its own destination either: whatever moved the
  route off that live store carried out of it, and wipes it under its own fence.

  A move changes the route only onto its own copy, and only where that holds what the source
  confirmed. Its last steps go through `POST /internal/move-seal`, on both stores
  (`packages/control-plane-api/src/scope-move-seal.ts`):
  - The target is held to the stamp this move's load left in it: no other move loads or empties it.
  - The source is sealed in the step that reads it last. It answers reads and refuses a write with a
    503 (`scope_moving`), to be sent again. A source that changed since the export is copied again.
  - The directory changes the route within 30 seconds of that or not at all (`notAfter` on the
    confirmed move), judged in the write itself: in both adapters, and in the tenant's own directory
    object where the route is written there.
  - What the stores are told when the move ends follows the route, read once no bind of the move can
    land. A source the scope is still routed to takes writes at once. One it is routed away from takes
    none again and answers `scope_moved`, until its clean-up or another load. If the scope is routed
    back to it without a load, the next move's tail or the clean-up opens it, and so does staff's
    release (`POST …/kept-copy/resolve`).
  - A move that died says nothing: a store it held lets itself go 60 seconds after, by its own clock.
  - An end whose script does not answer the call is read right before the route changes and not held.
    The move's answer and the bind's row in the admin log say so (`sourceNotSealed`, `targetNotHeld`).
  - A parent and its children run on one script (K-64). A write that changes the script of one of them names the
    script and version of the scope itself, of its parent and of every child that is not archived, and the store that
    writes compares them in that step (`packages/kernel/src/scope-family.ts`): one that changed, was not named or is
    still being set up refuses it. A child is made active the same way, beside the parent its maker read. A bind or a
    preview push onto another version's script takes the children along, each with its own copy and seal, after the
    scope itself. A directory from before this rule compares nothing, and the move's answer says so (`familyNotJudged`).
  - A copy that took a write after the move is kept for staff when the clean-up finds it.
  - An event the broker delivers to a scope held this way waits a few seconds, and that is no attempt.

  An app's sign-in records (its `IdentityDO`: who signs in, open invites, the owner's seat, the settings
  delivered to it) are in a store of their own, one per team and script, and a move takes the scope's rows there along
  (`packages/control-plane-api/src/sign-in-move.ts`). The scope is marked in the directory for the last steps
  (`HostAdmin.markScopeMove`), so no settings delivery and no change to its people is under way in them. The mark, the seals,
  the ledger's entries and the bind carry one id, the move's, and are taken in one order:
  1. Both scripts are asked whether they can hand the rows over, and whether their scope's store can be held still. One
     that cannot do both is a 409, with nothing copied: push the app again. So such an app has no way back to a script that cannot.
  2. The ledger names the move, and the data is exported to the target's stage. The sign-in rows are written there,
     then the data is loaded. Of two moves at once the first to write its rows has the target.
  3. What waits on others: the rollback copy, the publisher's approval.
  4. The mark (90 seconds, by the directory's clock), then the target's hold, then the source's seal.
  5. The last look at the sign-in rows in the source. Changed: everything is let go and copied again. A source that could
     not be sealed, or a target that could not be held, is the same 409 as in step 1: an earlier version was uploaded over it meanwhile.
  6. The bind, in one write: it lands only on a live ledger entry, a standing mark and before `notAfter`, and ends the mark.
  7. The source is left sealed. A sign-in change that came after the last look is brought along where the target
     still holds what was written there, and is told to staff where it does not.
  8. The clean-up takes the old copy, both stores of it, once the move's lease and the time a router may keep an earlier
     route (`STALE_ROUTE_MS`) are over. It sends on whom the app erased and which sessions it ended there meanwhile. Rows that
     changed keep the whole copy, and staff are told. Rows that an earlier move had brought there are what says that it took any
     along. So before they go, the script that move left is asked whether it says what it holds, while its own copy is still to be
     settled. Where it does not, staff are told once.

  Staff settle a kept copy as one: a discard and a restore forward both take its sign-in rows with it. A restore forward loads the
  scope's data and leaves the sign-in rows of the script the scope runs on as they are, so it is refused where those hold nobody who
  signs in and the kept copy does, until one person signs in there or the app is pushed again. Rows that could not be removed, or whose script does not say what it holds, keep the ledger's entry.

  A script that holds data or sign-in records of the scope which no move on record left there refuses every move onto it, until staff
  have looked. `GET …/kept-copy?script=` shows what is there beside the store the scope is served from, counted table by table, what a
  discard would take (`left.discards`) and the marker of it (`left.marker`: the store's own, and the digest of the sign-in records).
  `POST …/kept-copy/resolve` with `discard`, and with that marker as `expect`, lets the data go, the sign-in records with it, or the
  records alone where no data has to go. Records that could not be removed are shown again, and the same call lets them go. It is
  refused for the script the scope is served from, for one a move that has not ended names, for a scope with no script on record or
  that has not come up, where the served store has no rows of the app's own (the platform's do not count) or cannot say, where the
  served script does not hold sign-in records of the people who sign in, and when anything changed since it was shown. For a script
  that keeps no marker, or does not say whether sign-in records are there, the way on is to push the app again, built with a current
  kernel, and to move the scope onto that version. **Compare the two counts before you confirm:** rows that a
  migration puts in count as the app's own, so a served store that is new and otherwise empty is not refused. It runs under the
  scope's move mark, so no move or rebind changes the route meanwhile, and each call has a deadline that ends before the mark does. A copy its store marked as kept because it was written to
  just then is held to the same rules, as long as no move on record left it. The admin log keeps who, the script and the counts, in a
  row before (`started`) and one of how it ended; `started` alone is an answer that was lost. No move, promote or sweep does this by itself.

  No seal holds the sign-in store. Most of what an app writes there it begins in the scope (a newcomer's role, an invite's
  single use, a member's roles taken back), so the seal refuses it, the sign-in store hears nothing, and it is made when it is sent again.
  What an app writes there alone, an owner's claim by address or an erasure, is what steps 7 and 8 are for.

  A move that fails lets go in the order mark, ledger entry, seals, so its bind can no longer land by the time its source takes writes
  again, and then takes its sign-in rows back, unless the route read after that says the scope runs on them. One that died leaves each to its own clock, and the sweep takes its
  rows and its copy. Where the target's script does not say what it holds, its entry stays open: after a failed move always, and in the sweep unless the version there is
  known to keep no sign-in store and the source's script keeps no rows. A preview's bind carries the data alone. A rebind that leaves the data behind has nothing to hold: it takes the mark and is one write.

  An install that has come up and has no script on record is not bound to a version with a script of its own, nor rebound onto another app: a 409,
  before anything is written, that says to serve it first with `adopt-serving`. An install that names its app without the team's prefix is
  adopted under the name the app is registered under, which goes on its record, unless the tenant keeps a store under the other one. A first
  install is bound before it comes up. Where its app resolves by slug is not a record of where it runs.
  A scope still provisioning, a preview and a fork run where their app resolves by slug, and that store is asked first: one that holds
  data is a 409, and one that cannot be asked a 503, to be sent again. A store that holds nothing, and a bind to the very script it is in, go
  on. After that 409, platform staff look at where the scope's data is before it moves. An adopt onto the
  script the scope is already in leaves nothing behind, so it goes through whatever else that version holds.

  Every move that loads a scope into a script first asks what that script holds of it. The load replaces it, so it has to be
  nothing, or a copy the ledger accounts for: one an earlier move left there, or one a move that ended early loaded, known by the
  stamp of its load. Data that no move on record left there is a 409 before anything is written. Both stores stay as they are,
  staff get one row for it however often the move is sent, and a person says which of the two is right. A script that cannot say
  what it holds is a 409 too, to be sent again. A target written to after it was asked refuses the load.

  A move back onto a script is refused while the copy left there changed after the scope left it. A
  rebind onto another app is refused, and names the stores, where the install has attached files or a
  tenant database: the directory holds both under the app's name. It is asked before anything is
  copied, and again while the source is sealed.

  A copy into a scope's store is refused before its first page when the source is larger than
  `COPY_MAX_BYTES` (4 GiB, `copyMaxBytes` on the control-plane API). The refusal is 413 and names
  the size. The limit is structural: while the destination commits, it holds the staged rows and
  the loaded rows at once, under a Durable Object's 10 GB, so a larger scope would copy every page
  and then fail at the commit. The size is the source's `databaseSize` (#1524). A deployment
  that cannot read one is copied as before. Two copies are not gated: a backup, whose destination
  is not a Durable Object, and the tombstone re-carry, since refusing it would leave the scope
  routed to a wiped store.

  A preview fork can copy less than this (#3232). The limit above is what a store can hold; the
  cost of a copy is the rows it writes, about five and a half per row copied (staged, loaded,
  indexed), so a large source is expensive long before it is refused.
  - **A sample** (`sample: n`, `substrat preview create --sample n`) is read by the source itself,
    in SQL, as a filter on the pages and change batches it already serves
    (`packages/kernel/src/dump-sample.ts`). Each table of the app's and its published modules' keeps its
    newest `n` rows by rowid, among those whose declared parents (`pragma_foreign_key_list`) it
    keeps: parents are planned first, so children follow them. The first page fixes each table's
    floor (the rowid its newest `n` start at) and echoes the plan; every later page and change
    batch is read under it, so the capture and catch-up keep the copy true at one moment, and a
    row that leaves the sample during the copy (re-parented under a row it left behind) reads as a
    delete. The spine follows the rows by id: outbox events, attachments, deliveries of those
    events, and grants and links naming a row the sample left behind are left behind. Every other
    spine table is copied whole. Not followed: a reference inside a cycle (a table referring to
    itself), and a reference the schema does not declare. A source that does not echo the plan
    predates samples, and the copy is refused rather than made whole.
  - **A cost cap** (`maxRows`, `--max-rows`) is read before anything is reaped or provisioned: the
    source counts the rows the copy would move (`estimateDump`, exactly, or on a probe of a large
    filtered table), and over the cap the create is refused (413) with the count and the largest
    tables, or with `sampleOverCap` copies that sample instead. A source that cannot count is
    copied ungated, as an unknown size is above.
  - **Masking** (`scope pull --masked`) is not changed: it pseudonymizes each value it reads, by
    column name, so a masked dump of a sample would mask every value the sample carries. A preview
    fork is not masked; a sample is what makes it smaller, not safer.

Once a cloud export lands in a local file it's a real SQLite again — `cp`, `VACUUM INTO`,
Datasette, a step debugger all return. **Pull once (logical, governed); branch freely after.**

## 4. The governing law: migrations are forward-only

Append-only `SqlMigration[]`, never edited. That is what makes the snapshot model necessary
*and* what bounds it:

- **Snapshot-from-an-era + that era's version (or later) → always valid.** Fork prod today
  (frontier = version N), bind version N+, migrations roll forward on the copy. This is the
  killer case: rehearse a new version's migrations against real-shaped data, throw the fork
  away if they break — prod never saw it.
- **Old version + *today's* prod data → generally invalid.** You cannot un-run migrations, so
  you **cannot live-downgrade** prod across a schema change.

Consequence: you keep an old version runnable by **snapshotting the data from when that
version was live**, not by pointing old code at current prod data. Rollback strategy becomes
**fork-before-you-promote**: snapshot right before binding version N, so a bad N leaves a live
v(N-1) instance at its correct frontier to fall back to. A promote does this by itself
([K-79](../decisions/K-079-a-release-that-changes-the-database-is-served-only-after-the-data-it-migrates-is-copied.md)):
it copies each owned install before the new code is served, into the platform's backup store, or as a fork
where the data may not go there. An install whose script serves a copy marked as carried away has no data
there to copy; the promote is refused, naming every such install, until a person acknowledges them by name
(`acknowledge.copySkipped`, taken only from a person's sign-in). `migration_digest` is already the
tracked quantity — `promoteVersion` refuses a migration change unless acknowledged — so the
system already knows when a pairing crosses a migration boundary.

## 5. URLs & cardinality

Routing is whole-string lookup, so each URL is a `hostnames` row → `(tenant, scope, surface)`;
you add rows, not resolver logic. Extending the `app-tenant` naming with a reserved `--`
separator (so a preview tag can't be confused with a tenant handle):

| URL | scope | version |
|---|---|---|
| `callout-sesamy.global.substrat.run` | prod scope | prod-channel version |
| `callout-sesamy--v3.global…` | fork of prod (snapshot @ fork time) | version 3 |
| `callout-sesamy--test.global…` | a pinned fork, rebound on every merge | whatever `main` last built |
| `callout-sesamy--pr-42-9917.global…` | a fresh clean room per CI build | version bound once, never rebound |
| `callout-sesamy--v1-archive.global…` | retained fork from the v1 era | version 1 (frozen) |

(The middle two are the environment rows: a *sticky* URL whose binding moves, and an *immutable*
per-build one whose binding never does. There is no `--staging` row — the staging channel was
retired in #515; a staging environment is a scope with data, which is to say a preview.)

A pinned tag can be named an environment of the app (D-83, #3530): `substrat environment add test`
records the name in the directory (`app_environments`, per tenant and app), over the preview whose
slug is `<app>--test`. Production is never recorded; it is the app's installs, listed first. Once
named, the preview routes keep that preview pinned (a create with no `--ttl` leaves it so, and one
with a `--ttl` is refused) and refuse to reap it until the name is taken off. How it routes, what
it runs and that it causes no outbound effects do not change.

A named environment may serve from a script of its own (#3530 step 4): `substrat environment serve
test --version <id>` uploads the version onto a fresh script, `<stem>_e<ulid>`, and moves the
preview's data there once, data-first, as adopt-serving moves an install (§4's carry is not used).
From then on every serve, `preview create --tag test` from CI included, replaces that script in
place and moves only the version pointer, so the data is no longer copied onto each version's
script, which is what K-33 ended for production. The record is four columns on the environment's
row (`serving_ref`, `serving_version_id`, `serving_do_classes`, `serving_migration_tag`), and the
script is fixed for the environment's life. Two more hold a serve's lease (`serve_claim`,
`serve_claimed_until`), so an environment's serves run one at a time: an upload lands before its
record, and two at once could leave the script running the one whose record lost. The upload is the per-version script's: the version's
own bindings, no tenant store and nothing of production's (a secret put by hand on production's
script is not on it). The scope is still a preview, so it still causes no outbound effects and is
no end of an edge. Its route runs the version it is bound to, which is what its script was last
served. A `--refresh` is refused, as on every named environment (below); the name comes off
only with the data (an archived preview keeps its data, so it counts) (`environment rm test --delete-data`, which reaps the preview through every
script that holds it). The environment's own script is then deleted from the namespace (D-83, owner
decision 2026-12-06), with its Durable Object classes and their storage, and only when
`environmentScriptDeleteRefusal` finds nothing on it still wanted: the name has the shape only an
environment's script has (`<stem>_e<ulid>`, never production's stable script, a major's or a version's
archive script), no scope of the app in the tenant other than `reaped` is served from it, no copy-ledger
entry other than `done` names it, no living scope was moved from it, whichever app that scope belongs to
now, and the reap stranded nothing. A scope or a copy that would keep it
refuses the whole call before anything is reaped; stranded storage keeps the script and is reported
(`scriptKept`). It all runs under the environment's serve lease, and the script goes before the name, so
a delete that fails is finished by the same call retried. Per-version archive scripts are never deleted:
they are the bundle store every later serve reads from.

A **listed** app's environment has a script per major, as production does under K-65 (owner decision
2026-12-06). A serve whose version is a newer semver major than the one the environment's script runs
uploads it onto a fresh script of the environment's own (`<stem>_e<ulid>`, with its full class set) and
moves the scope there once, data-first. Before the flip it takes a rollback snapshot on the script it
leaves, kept as long as a pre-promote snapshot, and the record keeps that script as an earlier major
(`earlier_majors` on `app_environments`). The snapshot, the move's copy and the scope that was moved from it
hold the script, so the guard keeps it for as long as that scope lives; `environment rm --delete-data` reaps
the scope and deletes the script with it.
`environment rm --delete-data` refuses while a rollback point is live, rather than leave a script nothing
names. A serve cut short between the record and the move finishes the move at the next serve. A private
app's environment serves every version on its one script, as its production does.

A serve onto an environment's own script is judged by the two checkpoints against what **that
environment** serves (#3638, D-83): its own script's version, or, on its first serve, the version
its preview is bound to. A serve whose permission digest or migration digest differs from that
version's is refused (`409`, reason `environment_checkpoint`, naming the environment, the version it
serves and the checkpoints unanswered) before anything is uploaded, until it is acknowledged for that
serve: `substrat environment serve test --version <id> --ack-migrations --review <token>`, the token
the refusal printed beside the diffs, read against the environment's version, so a person never
acknowledges a diff they were not shown (#2333). The acknowledgement is recorded on the environment's
`setEnvironmentServing` admin row and nowhere else, so one given in another environment, or on a
promote to production, never counts here, and this one never counts for them. The directory judges
it again in the write that moves what the environment serves, on both adapters. Production's promote
is unchanged.

**A push never reaps or empties a named environment** (D-83), wherever it is served from: its data is
the point of it and may hold a person's work, so only a person naming it removes it (`environment rm
<name> --delete-data`). A `--refresh` on one is refused: it names a tag, not the environment, and it is
what a stuck create is told to reach for, so it is not read as that word. A push to one whose preview an
operator suspended, archived or is archiving is refused too, with the data kept, rather than read as a
leftover and reaped. A preview still `provisioning` never served anyone (no scope returns to that status)
and a `reaped` one holds nothing, so a push replaces either as before, once a create in flight is past
its reclaim time. A world build that did not finish never suspends one (scope-facets.md §9).

What a push read at its start does not decide its two writes, since a person may name the tag while it
runs. Its reap claim (`beginScopeScriptReap` with `unlessEnvironment`) is refused in its own write when
the scope is a named environment's preview, and naming a preview refuses one a push has claimed
(`defineEnvironmentIn`), so of the two the one that writes first wins and the push is answered `409`
with nothing reaped. The expiry a push renews is refused in its own write too (`setScopeExpiresAt`, an
environment stays pinned), and the push carries on with the pin it found. On SQLite each judgement is in
the same directory transaction as the write. On Cloudflare it is in the control-plane object's write for a
tenant not cut over, and in the tenant object's unit for one whose scopes and environments are both cut over
(K-68). A tenant whose scopes are cut over and whose environments are not yet (separate families, so a
staged cut-over passes through it) writes a claim and an expiry first in its object, in a scope step, and the
directory learns them only once that step's owed write drains. So its environment writes run in the same
scope step (`environmentWrite`), which drains first: a name never lands between a claim's read and its
write, and reads the claim once it is there.

A named environment that has never served from a script of its own is served by its preview's carry:
each `preview create --tag test` copies the preview's data onto the pushed version's script and binds
it there, as before. That push is judged the same way, against the version the preview is bound to
(#3638), before anything is copied. The directory
judges a carry again in the bind's own write (`environmentBindRefusalIn`, both adapters), so no door
that binds an environment's preview moves it unacknowledged. It is answered on the same path: `preview
create --tag test --version-id <id> --ack-migrations --review <token>` binds the version the refusal
named without pushing again (a new push is a new version, which the review was not read for), and the
acknowledgement is recorded on that bind's `bindScopeVersion` admin row alone. The environment does
not move onto a script of its own for it. An acknowledgement sent for a tag that names no environment
is refused, since an ordinary preview has no checkpoints. CI's `preview create --tag test` sends no
acknowledgement, so a push that changes either digest waits for a person to answer it, whether or not
the environment serves from its own script.

A named environment causes no outside effects unless a person gives it connections of its own
(#3530 step 6, D-83): `substrat environment effects test own-connections` (`PUT
/verticals/:slug/environments/test/effects`, the app's owner only, audited as
`setEnvironmentEffects` with the scope and never the name) records the choice in one column on the
row (`effects`, NULL read as `none`). The rule every connection door asks is the kernel's
`connectionReachIn`, answered by the directory: an install reaches the tenant's connections and its
own (`all`), the active, pinned preview a named environment resolves to reaches the connections its
own scope owns once that environment was given them (`own`), and every other scope reaches none.
So with the choice made, the environment's scope may store a credential as its own (the upsert
relay with `owner: 'scope'`, or a consent round asked for as its own), bind it to itself, list,
poll and charge through it, and have a namespaced connector's routed event sent through it;
the sweep polls it. A platform connector's routed dispatch goes through it only where the
provider's registration declares a dispatch held to the scope's own connection (`ownDispatch`, the
drain handing it `connections: 'own'`). WooCommerce's write-back is the one that does: it writes
only through a store connection the environment's scope owns and binds, and refuses a request that
names the tenant's store, bound there or not, terminally and before the store is asked anything. Scrive's
signing requests are the other: a Scrive account is an environment's own alone (`environmentOwned`),
which the upsert relay stores for the environment's scope with Scrive's standing grants on it and
refuses an install's scope, since Scrive lands through those grants and keeps no binding. The scope
seals its parties' addresses to its own account's key in place of the tenant's (`sealingKeysForReach`,
on the pure host's `sealToConnection` and on every projection a hosted scope is handed), the dispatch
opens that account alone (`ctx.connection(provider, { own: true })`), and the sweep and callback read
signatures back through it into that scope while the choice stands. One with no Scrive account of its
own seals to the tenant's key as before and its delivery waits, opening no other. On a hosted app
a scope seals only to the keys a reconcile projects into it, and the sweep reconciles installs alone, so
an environment's scope is handed its own account's key by a reconcile of that scope. That reconcile runs
as soon as the account is stored (once behind `ENVIRONMENT_OWN_CONNECTION_RECONCILE`, the only path since
the owner's decision of 2026-12-06),
through the app's relay or a consent round (`reconcileEnvironmentOwnScope`): for that one scope, only
while its reach is `own`, carrying what the provision route carries, and writing no provision receipt.
An environment's script holds no owner record, because nothing installed the app there. So both
reconciles name the scope as an environment's, and its deployment seats it ownerless with its own
sealing keys where an install without a record is refused; no owner is made up or copied.
The tenant's connections and an install's are never reconciled by it. If it fails, `substrat scope
provision` is the retry. Microsoft 365's channel-file writes are the third:
a Microsoft 365 connection is likewise an environment's own alone (`environmentOwned`), stored for the
environment's scope and refused an install's. The scope binds its own channel folder through the binding
relay, under an on-request landing its running version declares (`placedBind` opens the scope's own
connection, and a scope's own connection binds that scope alone); the dispatch opens that connection
alone and writes into the folder its binding names; and the sweep reads that folder back into that
scope through the same door Scrive's return path takes, while the choice stands. The tenant's mail is
sent through the tenant's connections alone, so an environment's own Microsoft 365 is never a sender
for it. The other way round, an environment's own mail (a `send-email` intent its code raised) goes
through a mail connection its own scope owns (`drainOwnConnectionKind`; once behind `ENVIRONMENT_OWN_MAIL`,
the only path since the owner's decision of 2026-12-06): the drain hands it to `sendEmailHandler` with the scope's reach,
which sends only an address one of that scope's own connections covers (`resolveTenantSender` with the
scope as owner, never falling back to the tenant's), and refuses, final, a mail with no `from`, which
would go as the platform. The same rule opens the synchronous email relay (`/internal/email/send`) to that environment, and to nothing
else (`environmentRelayMail`): only while its reach is `own`, only with a `from`, and only on a call the
egress worker proved came from that environment's own scope. The relay's sibling rule (#2803) admits no
environment's mail, and neither does the platform credential alone; admitted, the relay sends through a
connection its scope owns, never the tenant's. Off, the relay refuses the environment as it refuses every
scope but an install, and reads nothing more for it. Bolagsverket's organisation lookups are the fourth, and with them every platform connector
that dispatches has a dispatch held to the scope's own connection: a Bolagsverket connection is an
environment's own alone (`environmentOwned`), stored for the environment's scope and refused an
install's; the scope binds it through the binding relay under an on-request landing its running
version declares, and a scope's own connection binds that scope alone; and the dispatch opens that
connection alone, reads the binding it holds for the scope, and lands the answer through it into
that scope. It never reaches the tenant's connections, which are production's: a tenant
upsert, a tenant consent round and the choice among the tenant's connections are refused, a routed
event with no own connection bound is settled refused instead of falling back to the tenant's, and
a namespaced connector's call into the environment resolves only through a connection its
scope owns. Everything else stays inert: mail other than its own through its own connection
(above), a peer call to anything but the environment's
pair (below), a platform connector's routed
dispatch wired without its own-connection half (the drain settles its event refused), schedules,
the egress of the app's own code, and the other intents. Taking the choice back (`… effects test none`), taking the name off or archiving the
preview makes it inert again at once: its connections stay, bound, and no door and no sweep reaches
them. A fork or a snapshot of the environment is another scope, and reaches none.

An edge between two apps is bound per environment (#3530 step 5, D-83's second position), and the
one edge built so far is the synchronous peer call (#1706). A peer call from the scope of a named
environment is answered by the scope of the **same** environment of the target app: `staging` of
one app calls `staging` of the other, `qa` calls `qa`, and production's install calls production's
install as before. The rule is the kernel's (`environmentPeerResolutionIn`), applied by both
adapters' `resolvePeerInstance` and by the hosted directory's `peerCallTarget`, which the router's
peer entrypoint reads. The pair is the active, pinned preview that environment's name resolves to
(`namedEnvironmentScopeIn`); it needs no connections of its own, because the call stays inside the
platform. The router dispatches it as a scope that is no install (`primary: false`), so whatever the
pair does in turn causes no outside effects, on its environment's own script under the version that
script runs, never production's policy. Nothing but production calls production: a target app with
no environment of that name answers nothing (`404`, naming the environment and the command that
gives the call a pair), and production's install is never answered in its place. Behind a router
switch that is off by default (`ENVIRONMENT_RECORDED_PEER_CALLS`), such a call is answered from
recorded calls instead (one-model §7.10): a person gives the environment a scrubbed recording of the
target app's answers (`substrat environment record <name> <app> <file>`, kept in `app_environments.
peer_recordings` and audited without its content), the directory hands it to a router that asks
(`environmentPeerRecordingIn`, only beside `not-installed` for a named environment's caller), and the
router answers a call whose operation and input match an entry exactly, dispatching nothing (an
input's redacted values are kept as digests of the originals, so two inputs that differed never share
an answer). A recording can be captured from a local run instead of written by hand: `substrat serve
--peer <dir> --record-peers` writes each call a served target answered, made as the calling app, to
`.data/peer-recordings/<caller>/<target>.json`, raw, which `environment record` scrubs before sending
(`packages/cli/src/peer-recorder.ts`).
Anything else, a call made for a person included, is refused as before. A person may instead pair an
environment with an environment of **another** name of the target app (`substrat environment pair
<name> <app> <env>`, kept per target app in `app_environments.peer_pairs`, audited): the same kernel rule
then looks for that environment in place of the one of its own name, on every path that resolves a peer
(both adapters, the hosted directory, the queued leg), and never falls back to the same-named one or to
production; `prod` is refused as a pair. Making a pairing is off unless the control plane is switched to
(`ENVIRONMENT_PAIRED_PEER_CALLS`, the API's `environmentPeerPairs`), and taking one away never is. A
preview no environment names, a fork, a snapshot, and an environment's scope that is suspended, archived
or expiring still call nothing. The relay between two environments' brokers (K-74) is carried behind
a router switch that is off by default (`ENVIRONMENT_BROKER_RELAY`): on, a named environment's broker
relays to its pair's broker, resolved by the same rule, dispatched as no install, with the pair's
environment named on the envelope (`relayEnvelope.target.environment`) so the receiving relay door hands
it to that environment's broker; off, it is refused as before. A scope supervisor refuses a relay naming
an environment, and the local relay router reaches none. Cross-app events go per environment behind
the same switch: the directory answers a named environment's broker which apps subscribe to a type it
exports, with the apps whose pair of that environment runs a version that imports it, never a production
install (`readRelaySubscribers` with `environments`), and the relay carries each event to that pair. An
environment's scope hands an event to the relay only where the control plane's switch of the same name is on too,
beside `DELIVERY_BROKER_RELAY`, and only an environment given connections of its own has a broker. The
sending side is the supervisor transport, which the router admits only for its first-party app list (#3491); #1705's sweep, which the
broker replaces, still pulls exported events between installs alone. The queued leg of a peer call (`peer-invoke`) reaches
the same pair, unless the control plane's `ENVIRONMENT_QUEUED_PEER_CALLS` is `off` (on by default; a
value it does not know stops it too, with a log line): the drain lets a named environment's `peer-invoke` through to its handler, which resolves the pair
by the same rule and has the router place it (`PeerCalls.invoke`, the one dispatcher that marks the
target as no install), keyed by the intent's id; an environment with no pair but a recording of the target app is placed
the same way, and the router answers it from the recording behind its own switch (above) or refuses it
as not found; an environment with no pair and no recording, or a preview no environment names, is
refused (`ENVIRONMENT_PEER_UNPAIRED`). The router's `unavailable` or a 5xx stays
pending, any other refusal fails, and only its status and code are journaled. Stopped, or with no
`PEER_CALLS` bound, it is settled inert. An environment's answer
is read from the directory on every call and is never published to the routing read model (K-72),
whose per-app serving entry holds production's policy.

> **Target architecture — the target names these rows.** A sticky tag in a CI file becomes an
> environment of the app, with production as the one every app has
> ([target §9](../target-architecture.md#9-versions-and-releases)).

The four cardinalities are independent:

- **App** (code) — one deployed `ScopeDO` *class* per version. Shared.
- **Scope** (instance) — one DO + one SQLite each; the isolation boundary (D-30). Many per
  app: one per tenant, plus previews/archives.
- **DO + database** — 1:1 with scope, always.
- **URL** — many per scope (surfaces, custom domains, preview/archive URLs).

"Many DOs" ≠ many deployments: each scope is a **named instance** (`idFromName(scopeId)`) of
one class, lazily created and **hibernating when idle** → ~zero cost at rest. Code shared,
data per-scope, addresses free. A new scope is a hibernating instance + a directory row — not
a server, not a deployment, not a schema change. That is what makes the fan-out affordable.

`scope.kind` already exists (the kernel never branches on it); `prod` / `preview` / `archive`
slots straight in, alongside `forked_from`, `forked_at`, and a read-only flag for archives.

## 6. Guardrails

- **A fork is a dead end.** The export copies the `_substrat_*` spine too, so nothing
  downstream (connectors, cron, billing) may consume from a preview/archive scope. Two halves,
  enforced separately: work **inherited** from the source is never re-run by a copy (the next
  bullet, #1686); work the copy **creates itself** is inert (#2005). A scope is inert when the
  kernel's `isPrimaryScope` says it is not the install (it has a `forkedFrom`, or its `kind` is
  `preview`): a fork, a snapshot (`archive`), a preview fork, or a clean-room preview with no
  source. It still runs its code, commits its writes and answers its reads. Door by door:

  | Door | What a non-primary scope gets |
  |---|---|
  | The platform-intent drain | Each intent is settled `failed`, attributed to the platform, with `INERT_SCOPE_REASON`, and no handler runs: connector deliveries, provision-sibling, archive-scope, provision-tenant, set-entitlements, peer-invoke (a named environment's, unless `ENVIRONMENT_QUEUED_PEER_CALLS` is `off`, reaches its pair through the router instead, see above). The drain decides from the scope's kind and lineage itself, and lands no ops-failure row for it. |
  | Executors and connectors in process (both adapters; the emitting call's tail and `drainDue`) | Each delivery is journaled terminal with the same reason (`ExecutorDrainReport.inert`), and no handler runs. A host with a directory asks it. A CP-less hosted app has none, so it asks the scope's own storage: every copy is loaded as a restore, and the platform flags each restore onto a scope its directory says is not primary, a preview's (a clean-room preview's restore of nothing included) and a snapshot's too. The store records that classification (`_substrat_copy_origin.is_copy`, #2009). It is apart from #1686's copied-events mark: a load into another scope id moves the mark and classifies nothing, so one install's backup restored onto another install is still an install there, whose own effects run while the work it copied never does. A row written before #2009 held both facts at once and still reads as a copy. A copy made before every copy carried that row holds none, so the control plane marks it: every carry onto a scope its directory says is not primary asks the app to stamp the row (preview reuse is such a carry), and `POST /scopes/mark-copies` (staff only, paged, resumable, admin-logged as `markScopeCopy`, with a dry run; `pnpm scopes:mark-copies` walks it) stamps the rest, suspended and archived ones included. Activate, unsuspend and unarchive stamp a copy before it comes back to life, and refuse when a hosted copy's marker cannot be written. A hosted copy whose deployment does not resolve is failed work; a co-located one is skipped, since its host reads the directory. Every marker request carries the directory's classification of the scope, and the app refuses to mark one classified primary. A mistaken mark on an install is cleared, one scope at a time, by `POST /tenants/:t/scopes/:s/clear-copy-mark` (staff only, logged as `clearScopeCopyMark`). That is refused for a scope the directory calls a copy. It clears the classification only and keeps the copied-events mark, so it also corrects an install restored from another scope's backup before #2009, and that backup's work still never runs there. A CP-less host's connectors are routed onto the intent drain above in any case, a copy's included, since that host cannot tell a named environment given connections of its own from any other copy: the drain decides, by the directory's `connectionReach`. |
  | The app egress worker | Every third-party subrequest is refused 403, even to a host the version declares and even on an unenforced pre-#303 manifest. Model calls to a third-party provider are such subrequests. Another app on the platform answers only reads (GET, HEAD, OPTIONS); a write to it is refused the same way. The copy's own addresses (every hostname of its scope: its other surfaces and its custom domains) are treated as the primary would treat them: platform-base loopback is allowed without a declaration, and an external custom domain still requires one. The relay still answers. Everything a copy is allowed leaves with `redirect: 'manual'`: a redirect the egress worker followed would be its own, unpoliced subrequest, so the 3xx goes back to the copy's code, and its next request meets the rule again. Another app's custom domain is outside the platform's base domains, and egress cannot tell it from a third party without a lookup, so a copy's request there is refused like a third party's, reads included: the conservative side of the rule. The directory's route read decides `primary` and lists the scope's active hostnames (at most `ROUTE_SCOPE_HOSTNAMES_MAX`, read through `hostnames_scope`), and the router carries both, with the dispatched hostname, on the dispatch. A router that predates the field sends none, which passes as before: fail-open for that skew window only. A call through the egress gate (D-91, `fenceGatedCall`) carries no `primary`, since one script can serve an install and its copies, so the fence refuses every such call as `inert`, an install's included, until the call can show where it comes from. |
  | The email relay, the connection relay, connect-url | Refused 403 at entry: nothing is sent, no credential is written or rotated, no consent URL is minted. A consent round's callback stores through the same connection relay, so it is refused at write time, however old the round. |
  | Recurring schedules and freshness checks | Never run: the sweep filters on `isPrimaryScope` (lineage alone used to let a clean-room preview through). A CP-less app's own sweeper never learns a non-primary scope, because its roster is filled only by `/internal/provision` and `/internal/reconcile`, which the platform calls for installs (a preview is materialized by a restore). |
  | Peer calls, cross-app producer kicks, the provision reconcile, serving and upgrades | Primary-only already, by the same predicate. |
  | A named environment given connections of its own (#3530 step 6) | The one exception, made by a person per environment: the connection doors, the connector sweep, a namespaced connector's routed event, WooCommerce's routed write-back, Scrive's signing requests, Microsoft 365's channel-file writes and Bolagsverket's organisation lookups (the first-party dispatches with `ownDispatch`) admit that environment's scope through connections its own scope owns, and never the tenant's (`connectionReachIn`). So does its mail, queued (`send-email`) or through the synchronous email relay on a call proven to come from its own scope, through a mail connection its scope owns and never as the platform. Every other door above still treats it as inert. |

  Two intent kinds still land, because they **record** something that already happened rather
  than ask for something to happen. One is `model-usage`: inference on the platform's own model
  binding (`env.AI`) is allowed in a copy, because it changes nothing outside the platform, and it
  is metered like any other. Refusing the usage line would make it unmetered, not absent. The
  other is `sweep-runs`, which is telemetry. Left alone on purpose, because none of them is an
  effect outside the platform: the lake export (the platform's own audit store, under the copy's
  own scope id), resumable jobs (driven only by a CP-less sweeper's roster, which holds installs;
  the kernel's own attachment-text job is in-scope work a preview's search needs), and the
  migration-progress count. So a copy changes no state outside itself: no third-party call, no
  write to another app, no mail, no change to the tenant's connections, no platform intent
  executed and no recurring work fired, while its inference on the platform's own models runs
  and is metered.
- **A copy keeps the source's history and none of its power** (#1686). A load into a scope
  other than the one the dump came from is a *copy*: a fork, a snapshot, a preview, or one
  scope's backup restored onto another. A load back into its own scope is a *return*: a
  backup restore, a carry onto a new version, adopt, rebind. On a copy:
  - link-share capabilities (`_substrat_capabilities`, `_substrat_capability_sessions`) load
    empty, so a live link never opens the copy (`capabilitiesForLoad`);
  - nothing the source queued produces an effect: pending intents and running job runs settle
    `failed` and executor retries turn terminal, each "not carried" (`settleCopiedWork`). The
    copy records its origin and the highest event id it brought in (`_substrat_copy_origin`;
    whether it is also *classified* a copy is the directory's to say, #2009),
    and consumer dispatch, executor dispatch and the Tier-2 drain read only events above it
    (`emittedHere`). Both loaders re-seed the event-id floor from the loaded outbox (#1335), so
    the copy's own events always sort above that mark and flow normally.

  A return changes none of it. An unknown source counts as a copy. Provenance is whatever the
  load is told: every platform copy names its source, but a staff restore of a file presented
  as the target's own backup is treated as a return and keeps what the file carries.
- **The local sink crosses the trust boundary.** Server-side forks stay in the governed
  environment; pulling to a laptop does not, and that is a different risk class:
  - **Residency.** Jurisdiction pins *execution*, not just storage (K-7/K-32) — the reason
    `eu`/`us` are gated until Regional Services. A prod export to a laptop is data executing
    wherever that laptop is; a residency violation for anything but a `global` scope.
  - **PII.** Real customer data (the dashboard roster even holds plaintext invitee emails).
  - So the local sink is **permission-gated, audited** (an `exportScope` is an admin-log
    event), and **masked/subsetted by default**; a full-fidelity pull is **break-glass**,
    logged, `global`-only unless residency explicitly permits.
- **Preview URLs are not public** — they run unadmitted code against real-shaped data, so they
  are gated to builder/tenant/staff and marked non-canonical.

### A masked copy does not go back over a live app

The sweep judges column names, so it names the platform columns it treats apart: tuple,
idempotency and switch subjects (a `type:id` reference), outbox and job-run `subject_id`, and
`_substrat_table_owners.table_name` (`PLATFORM_COLUMNS` in `mask.ts`). Those are kept, so seats
and links still hold in the copy. **Ids are kept as they are**, a module's own included: the same
id stands in `object`, `entity_id` and the module's own column, so an app that uses an address as
an id shows it in a masked file.

A masked export adds a `substrat_masked_copy` table (not a `_substrat_` name, which a host that
does not build it refuses). It travels with the tables, so a `.sqlite` file and an older client
carry it, and a copy it is loaded into keeps it. Both doors that replace data from a file (`POST
…/scopes/:scopeId/restore` and the dashboard's import) refuse it when the target is a live app's
scope, a new empty one included, before anything is written. A preview, a fork and a named
environment (which is a preview's scope) take it, and so does a local world, which opens the pulled
`.sqlite` with `adapter-sqlite` and goes through neither door.

What makes a file masked, in order: the table; else the file's own word (`masked` in a restore's
body, which adds the table as it loads); else, for a file written before both, every seat and link
subject reading `[masked]`. So the full export of a live app that still holds a dead seat from
such a file goes back.

A backup taken of a copy that was loaded from a masked file is masked too, so `POST
…/backups/:capturedAt/restore` refuses another scope's backup of that kind over a live app, reading
every entry before anything is staged. That door judges by the table alone. A scope's own backup is
not asked: a live scope takes no masked load, so it goes back with no entry read twice.

"Live" is the scope record: not a preview (`kind`), not forked (`forkedFrom`). No field says that a
whole deployment of the platform is not production, so an install on a test plane is a live app
there.

The `restoreScope` admin row records `loadedFrom` (`file` or `held-backup`) and `masked`.

### What `--masked` reaches, and what it cannot (#1369)

Worth stating plainly, because the sentence a team wants to say after a masked pull is
*"this dump is safe to have on a laptop"*, and the answer has an edge:

- **Every table, not just the app's own.** Both sweep rules judge a COLUMN NAME and
  nothing else, so an app's tables, an **published module's** tables (`protocol_*`, `booking_*`,
  …) and the `_substrat_*` spine are masked by exactly the same rule. #1369 read the
  opposite off one export — `vertical_*` clean, `protocol_signature_requests.party_label`
  and `protocol_signatures.signatory_label` verbatim — and the cause was not a table the
  sweep skipped but a column NAME it did not recognise. A person-ish role label
  (`<role>_label`) now reads as PII, on the module's own row and wherever a fat event
  payload quotes it as `parties[].label` inside `_substrat_outbox.payload` or a
  `_substrat_platform_requests` intent.
- **What a masked dump does not carry.** The stored idempotency results, job runs and their
  step results, and the record of replayed imports arrive as empty tables. A queued platform
  request's `result` and `last_error`, a delivery's `error`, a capability's `label` and an
  attachment's `filename` are emptied; an issuer's own request journal is treated as the
  platform's. A cell holding bytes is empty, whatever its column is called. So a copy loaded from
  the file runs a repeated client call
  again (it has no memory of the key), and has no job history and no run to continue. A masked
  file is for looking, not for putting back.
- **The tenant export** (`GET /tenants/:tenantId/export`, staff) masks each scope the same way,
  and writes `[masked]` for a connection's label, account reference and last error.
- **Payloads are masked by key name.** An event's or a platform request's payload keeps every
  field whose key the heuristic does not recognise.
- **A published module's documented intent is not a guarantee.** engine-protocol calls a party
  label "a display name for the role, never PII"; a human types into the box, nothing
  enforces the docstring, and the masker must therefore read the box. Any published module adding
  a free-typed human-facing field should assume the same.
- **The limit is names.** A heuristic sweep only knows column and key names, so a column
  called `x7` holding a person's name comes out verbatim — from an app's table as
  readily as from a published module's. That is why §6 gates the pull rather than trusting the
  mask, and why open question 2 below still wants per-app declarative rules driven
  by `erasable` rather than by a regex.
- **Deliberately left readable**, because masking them would break the copy rather than
  protect anyone: ids and `EntityRef`s (`party_ref`), enum-ish siblings a consumer
  branches on (`party_kind`, `signature_kind`), non-person labels (`status_label`,
  `size_label`), numbers, and timestamps. Amounts and dates are also what keep the output
  **pseudonymized rather than anonymized** — a rare combination still re-identifies.
- **Is the salt stable across pulls?** It depends on one deployment secret, and the honest
  answer is *not by default*. `createControlPlaneApi` takes a `maskSalt`, wired from
  `MASK_SALT` on the control-plane worker; **absent, every export mints a fresh random
  salt**. So a masked dump is deterministic *within* one response — the same real value
  reads the same in its own row, in every payload that quoted it, and in the directory
  half — and two pulls of the same scope disagree unless the environment sets `MASK_SALT`.
  Setting it buys reproducibility (a masked world you can check something against over
  time) and costs correlatability (two dumps can be lined up); the salt is never written
  into the dump either way, and no mapping is stored anywhere.

## 7. Recovery: PITR complements the fork

Durable-Object SQLite has built-in **point-in-time recovery, ~30 days**, via the storage
bookmark API (`getCurrentBookmark()`, a bookmark-for-a-time, `onNextSessionRestoreBookmark()`).
It's a platform freebie — nothing is wired to it yet — and it is the *opposite* lever to §3:

- **Fork / `exportScope`** — non-destructive copy; prod keeps running. Preview & rehearsal.
- **PITR** — destructive **in-place** rewind of the same DO; prod loses everything since T.
  Disaster recovery. There is no native "restore a bookmark into a *new* DO" — a read-only past
  view still goes through the export path, not PITR.

Two production sharp edges:

1. **Data and version binding live in different DOs.** A rewind restores the scope's SQLite —
   including its `_substrat_migrations` applied-state — but `scopes.vertical_version_id` lives in
   the control-plane DO, a *separate* PITR timeline. No atomic cross-DO rewind. So: rewinding
   data while the binding stays at version N means N's code re-runs its migrations forward on the
   rewound data on next open (self-heals schema forward — right for recovering *data content*).
   Rewinding to *before* a bad migration requires **also** rebinding the version to N-1 in the
   control-plane — two coordinated rewinds, no atomicity between them.
2. **Rewind scope is per-DO.** One tenant's scope is a clean, self-contained rewind (blast radius
   = exactly that tenant's app — another win of DO-per-scope). The control-plane is a singleton,
   so rewinding *it* to recover one tenant clobbers every other tenant's directory changes since
   T. Control-plane PITR is environment DR, never the tenant-scoped tool.

## 8. CLI

The surface already exists (`packages/cli`: `login`, `versions`, `push`, `--tenant`):

```
substrat scope pull <scopeId>   # → ./.substrat/<tenant>__<scope>.sqlite  (gated · audited · masked)
substrat dev --scope ./.substrat/<tenant>__<scope>.sqlite
```

Mirrors `vercel env pull` / `wrangler d1 export` / `planetscale connect`.

## 9. Execution topology — where the data ops run (the control-plane ↔ app split)

> **Target architecture — the target changes both ends of this hop.** The directory becomes a
> registry and one object per tenant
> ([target §10](../target-architecture.md#10-the-platforms-own-data-at-scale)), and the control
> plane's calls into an app carry a signed envelope
> ([target §3](../target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)).

§3–§8 describe the primitives as if one process owned both the directory and the scope's
SQLite. Production splits them, and that split decides where every data op executes.

**The invariant.** A scope's data DO lives in the **app's own WfP deployment**, addressed
by its **bound version's** `deploymentRef` (each `substrat push` is a separate script = its own
DO namespace). The control-plane worker holds the **directory** (the singleton `ControlPlaneDO`:
scope/version/hostname rows) plus a **module-less placeholder** ScopeDO that exists only so
`provisionScope` has something to instantiate. Two tiers:

- **Directory tier** (control plane): scope rows (incl. `kind`/`forkedFrom`/`forkedAt`/`expiresAt`),
  `bindScopeVersion` (a pointer flip), enumerate-expired. Reached via `HostAdmin`.
- **Data tier** (app deployment): the real SQLite, reachable only from inside that
  deployment's own `CloudflareScopeHost` (its `env.SCOPE` is the real namespace).

The platform already crosses the split for exactly two things, via the deliberately tiny
**`VerticalClient`** (`/internal/*`, `PLATFORM_SECRET`-gated): `provisionInstance` (create a scope
DO) and read-only introspection (`listScopeTables`/`readScopeTable`, routed to the scope's
**bound-version** deployment by `resolveVerticalVersion`). Its minimalism is a stated trust rule —
every other verb "would be authority the platform holds over someone else's code."

**Why §3–§4's primitives are in-process only.** `exportScope`/`importScope`/`snapshotScope`/
`deleteSnapshot` all reach the DO via `this.scopeStub` = the host's *own* `env.SCOPE`. That is
correct inside a deployment (an app's own; the contract tests) but from the **control plane**
resolves to the empty placeholder — so they have no production reach today. They are sound
building blocks; production needs them **routed to the app deployment**, exactly as
introspection is.

### The resolving observation: snapshot & GC never move data

The trust worry — the platform gaining dump/clone/wipe power over a builder's app — mostly
dissolves once you track **where the bytes go**. A **rollback snapshot** binds the fork to the
*source's current version*, so source DO and fork DO sit in the **same** deployment: the whole
export→import runs **inside that one app**, the platform only says "snapshot X → Y", and **no
scope bytes ever reach the control plane**. Same for `deleteSnapshot` ("wipe Y", run in Y's
deployment). Only the local pull (§8) and a cross-version preview move a dump out — and those are
what §6 already gates.

| op | topology | bytes leave the app deployment? |
|---|---|---|
| rollback snapshot (fork bound to **source's** version) | one app call: local export+import | **no** |
| auto-snapshot on migration-bind | same, before the pointer flip | **no** |
| `deleteSnapshot` / GC reap | one app call to the fork's deployment | **no** |
| **cross-version preview** (fork bound to a **new** version) | export in source's deployment → dump via control plane → import in the new version's deployment | **yes** — gated (§6) |
| `scope pull` to a laptop (§8) | export, read a page at a time and held to 32 MiB of data per file (a larger app is backed up instead) → out of the platform | **yes** — break-glass (§6) |

The first three are the safe common core: they add only "do this locally" verbs to the app
harness, and the platform orchestrates without seeing data. The **cross-version preview** — the
"run a NEW version against a snapshot" killer feature (§2) — genuinely needs a cross-deployment
dump move, because the fork's code must run in the new version's namespace; it inherits §6's
exfiltration gates and is a later, harder slice.

### What this makes the build

- **New app-harness `/internal/*` verbs** (mirroring `provisionInstance`): `snapshot
  {sourceScopeId, newScopeId}` (local export+import; returns a summary, no data) and `delete-scope
  {scopeId}` (wipe the DO). Added to `VerticalClient` and each app's server harness.
- **Orchestration in control-plane-api** (mirroring the introspection branch): resolve the scope's
  bound-version deployment, delegate the data op, then do the directory writes (provision the fork
  row + provenance/expiry and bind it; or delete the row + hostnames). App-then-directory,
  like `provisionInstance`.
- **`bindScopeVersion`'s `opts.snapshot`** moves from an in-process `snapshotScope` to this
  orchestrated one.
- **GC** runs at the control plane: enumerate expired forks (directory), delegate each DO-wipe to
  its deployment, then delete the row. The **CF cron then belongs in the control-plane worker and
  is correct** — the placeholder-orphan hazard is gone because the wipe is routed, not local.

### The remaining trust line

Even with no data crossing the boundary, the platform gains two new lifecycle verbs over a
app's scopes (`snapshot`, `delete-scope`). These are **infrastructure, not domain** — they
touch the DO's storage lifecycle, never the app's operations — and they extend the authority
`provisionInstance` already asserts (the platform creates scope DOs; now it may also snapshot and
reap them). That is the line to ratify: the platform holds **scope-storage lifecycle** authority
over apps, but reads/writes domain data across the boundary only through §6's gated paths.

### Preview settings and external sign-in (#1704)

A pushed version may set `previewCarry: true` on a declared, non-secret `envSpec` key. On
each preview push, the control plane asks the parent deployment for only those keys through
`/internal/preview-config` and delivers present values to the new version's preview scope
through `/internal/configure`. The app implements `onReadPreviewConfig` beside
`onConfigure` to read its per-scope settings. The flag is off when omitted; a secret setting
cannot opt in. Other settings remain absent from the preview and use the new deployment's
defaults. A clean-room preview has no parent settings to carry.

A named environment also holds **connector recordings** (D-93): a scrubbed recording of a connector's
calls per provider, in `app_environments.connector_recordings`, at most 128 KiB each and eight to an
environment. Staff give one (`substrat environment connector-recording`, `PUT
/verticals/:slug/environments/:name/connector-recordings/:provider`); whether the app's own builder may is
open (#4482), and until then it is refused. One not marked `scrubbed` is refused,
by the CLI and by the directory; one that is marked the directory scrubs again, so the mark is not taken on
trust. The headers and bodies the connector sent are dropped, since a replay matches on method and URL alone
(kernel `scrubbedConnectorRecordingOf`), and the admin row names the provider, never the recording. Production holds none.

A person who chooses `recorded-connections` as the environment's effects has its connector calls
answered from those recordings, and none sent (D-93 Q4). Everything else is as with `own-connections`:
the reach is `own`, so the same doors store, bind and dispatch. What differs is decided where a
connection is opened. `openConnection` refuses a connection of such an environment unless the caller
says it answers from a recording, and then hands it on with the recording (`recorded`), so a path that
was never taught this fails instead of reaching the provider. A platform connector's `fetch` is then
the kernel's `recordedConnectorFetch`; an app's own connector is sent the recording in the call, with no
egress host admitted, and the app's host answers from it. An app deployed with a host from before this
refuses the call, unread. Each call replays its recording from the start: a request is matched by method
and scrubbed URL, answered in recorded order, the last answer again once they run out, and refused when the
recording has no answer for it; the refusal names the method and the host, never the path, which may hold a
credential. A credential given there is stored unchecked, since asking the provider about it would be a
call, with only what the connector makes without one (a certificate's keypair), and no consent round is
started. The choice is refused unless the control plane has
`ENVIRONMENT_RECORDED_CONNECTIONS` on (the API's `environmentRecordedConnections`); leaving it never is.
A control plane from before the choice reads the row as `none`, so a rollback leaves the environment inert.

An app's **service accounts** (#4322) are recorded in its deployment's directory, role to principal,
while their role seats are in the scope's data. A preview's deployment therefore holds the seats and
starts with no record. After the settings carry, on a fork and on every later push, the control plane
reads the source's record (`POST /internal/service-accounts`: principals alone, never a setting) and hands it
to the preview's deployment (`/internal/service-accounts/carry`), which refuses a scope its own
storage does not call a copy. The seat is provisioning's (`seatCopyScopeRole`), so a role revoked at
the source stays revoked. Only a role the source has no account for is minted, derived from the scope
and the role so every push finds the same one. A source that cannot answer gives the preview none, and
the push's notes name the missing roles. A clean-room preview has no source, so all of its accounts are minted.

A **named environment** (D-83, #3530) holds settings of its own on its `app_environments` row
(`settings`, a JSON object from a declared key to its value; kernel `setEnvironmentSettingIn`). A
person sets one with `PUT /verticals/:slug/environments/:name/settings/:key` (`substrat environment
set`), refused unless the version the environment serves declares the key and declares it no model
choice (`environmentSettingKind`), which is priced. The admin row names the key, never the value. The value is delivered
at once through `/internal/configure` to the environment's scope, and again on every serve, after
the carry above, so the environment's own value wins over production's for a carried key. A key the
version being served does not declare is held and not delivered. `DELETE` on the same path stops the
delivery and takes the value off the running app: for a key both versions let it carry
(`previewCarryKeys`, the serve's rule), production's value is delivered in its place
(`fromProduction`); any other key is removed through `/internal/configure` (`remove`). A repeated
call asks the app again. The answer says `removedFromApp` only when the app confirms it; an app built
before removals confirms nothing. A save, a removal and a serve follow one rule
(`correctEnvironmentDelivery`): deliver, read the settings again, and correct once where they no longer
match what was delivered, taking off a value removed meanwhile or delivering one set meanwhile; a
correction that fails is answered as not confirmed. Two further changes in the same moment can still
leave the app behind until the next save, removal or serve.

A key the served version declares **secret** goes through the same door and is held apart, in
`environment_secrets` (one row per environment and key, kernel `ENVIRONMENT_SECRETS_DDL`): the host
seals the value with its `SecretBox` before it reaches the directory, as it does a connection's
credential (`HostAdmin.setEnvironmentSecret`). No read answers a value: a list names the keys
(`secrets`), and the admin row says `secret: true`. A host with no seal key refuses (`unavailable`)
and stores nothing. A key is held one way, so setting it as one kind removes the other, and the cap
(`ENVIRONMENT_SETTINGS_MAX`) counts both. The rows go with the environment and with the tenant.

Only a delivery opens one (`HostAdmin.openEnvironmentSecrets`, which leaves an access receipt naming
the keys; no route answers it). Secrets are delivered where the settings above are, at once and on
every serve; production's are never carried. One that does not open under the host's key fails the
delivery by name. The version being served decides by its own declaration: a sealed value whose key it
declares plain is delivered, and a plain value whose key it declares secret is held back until it is
set again. Taking a secret away stops the delivery and leaves the running app its last value, so the
answer says to revoke it at its provider. `substrat environment set <name> <KEY>` with no value asks
for it without echo or reads stdin; with `KEY=value` the command says the value was typed
(`secret: false` on the body), and the plane refuses it for a secret key before storing anything.

The delete-scope hook clears a preview's delivered settings from the deployment being
deleted. After a push moves the preview to another deployment, `/internal/wipe-carried`
wipes the earlier deployment's scope data but does not clear its per-scope config rows:
that call carries no tenant ID for the tenant identity store. The earlier copy is then
settled as done, so a later reap does not visit it. Carry-specific rows left there hold
only values declared non-secret and opted in by both versions, in the tenant's own store
under the preview's scope ID. A named environment's own settings were delivered there too, so
its secrets stay there as well, as the preview's own login does: an environment served from its
own script moves once, and one served through its preview moves on each push. Nothing routes to
that copy, and revoking the credential at its provider is what ends it. After reap, that ID no
longer routes. Clearing those rows with the wipe would take either
carrying the tenant ID on the wipe call or reading the scope's provision receipt through
the host; those changes extend the wire or adapter surface respectively.

A team auth server can mint and reap a preview's own client automatically. An external
issuer cannot: the platform has no issuer administration integration and does not retain
the parent's client for a preview. Such a preview has no platform-delivered login. For now,
registering the preview callback and a distinct client at that issuer is a manual operator
step; this alone does not deliver the client to the preview. Build automatic external-issuer
registration, delivery, and reaping when a real external-issuer app needs previews.

### Seeded previews and persona sign-in (#3108)

A clean-room preview created with `seed: true` holds the version's own sample world and is
signed into by picking a persona. The builder studio's Run asks for one, for the version it
builds from the project's saved revision, or for the one already built from that commit when a
recent version of the app was (`GET /verticals/:slug/builds/:revision`, read off the
`manifest.build` stamp a source build writes), so a Run with nothing changed builds nothing.
Three parts:

- **The world** is the app's `src/world.ts` (`SeedWorld`: personas with their roles, and a
  `build` that makes the records through operations), named in the worker with
  `workerDoor({ world })`. The local seed runs the same world through `seatWorld`.
- **Seating** is `/internal/seed-world` on the version's deployment. It refuses any scope that
  is not a clean-room copy, read from the scope's own storage (`CLEAN_ROOM_COPY_SQL`: classified
  a copy, loaded from no other scope; a fork names its source and a carry keeps the row). Each
  persona is linked in the tenant's identity directory as a principal derived from the scope and
  its `sub` (`personaPrincipal`), because every push binds a new script whose directory starts
  empty while the data is carried. The records are built once: on create, or on a reused scope
  where none of the world's role holders holds a role yet. A persona marked `invited` is offered
  but not seated; it gets in by a member invite naming its address.
- **Sign-in** is the control plane's persona issuer, one OIDC issuer per preview at
  `<control plane>/persona/<preview scope id>`. The preview is delivered a plain `substrat:auth`
  pointing at it. The picker answers only a person signed in to Substrat who is on the
  preview's team. The client secret is derived from the preview's id under a key the issuer's
  Durable Object holds, so every push delivers the same secret. A code is single-use and bound to
  the PKCE challenge. The token endpoint refuses once the preview is no longer an active clean
  room. Each persona sign-in is logged with the person who made it.

A version that names no world gets an `unseeded` preview: it is created, and nobody can sign in.

### Who may fork production data (#3108)

A fork binds code the caller chose onto a copy of every row, and that code reads all of it. So
when the credential behind a create names a person (a tenant token minted for someone, as the
dashboard's and the studio's are), the plane judges that person in the app's own scope before it
copies anything: the person must be the owner of record, or hold every role the owner holds there.
The roster is read from the deployment that holds the scope (`/internal/members`, as the members
routes read it), and a deployment that cannot answer refuses the fork. A team role confers nothing
here, and "admin" is not a platform concept: an app names its own roles, so the owner's set
is the bar. A credential that names nobody (a CI push token, the CLI, staff) keeps the rule it
had, because it can already push code onto the production scope itself.

A create under a tag that already holds a fork rebinds that fork, carrying its data, whatever the
body asks for, so the person is judged against the scope that fork was copied from too, even on
an `empty: true` create or one naming another source. A fork whose source scope is gone is
refused to a person outright.

`GET /verticals/:slug/previews/fork-check` answers what a create would decide, without making
one, with a `code` for a caller that words it itself: `not-installed`, `several-installs`,
`no-such-scope`, `not-owner`, or `owner-unknown` when the roster could not be read (a verdict on
nobody, so a caller must not tell the person they are not the owner). The builder studio reads it to offer "Production data" beside the seeded Run. It
forks under its own tag (`studio-data`), apart from the seeded `studio` slot, since a tag keeps
the kind it began as. The studio makes the fork as the signed-in person: it asks the plane for a
tenant token naming the login's principal in the team (`/internal/builder/identity-tenants`
carries it), never with its own credential. The preview signs in through the app's real login
(#1704).

A team member whose access to the app is through an invite has a principal of their own there,
not the one their team login maps to, so the plane cannot see that role from the studio and
refuses them. Linking the two is a follow-up.

## 10. Open questions

0. ~~Per-PR previews (composition of §2 × §9)~~ **Built + decided (2026-07-30, D-43).**
   `substrat preview create/delete/ls` + the builder-reachable `/verticals/:slug/previews`
   routes (`orchestratedPreview`) compose the primitives below into a per-PR flow: a PR
   forks the tenant's prod scope, binds the pushed PR version to the fork (a private
   app self-admits, so no admission relaxation — D-36), mints a non-canonical
   `<label>--pr-N.<base>` hostname, and is reaped on PR close (with `expiresAt` GC as the
   backstop). This is the §9 cross-version path (dump moves between deployments), so it
   carries §6's gates: `global`-only, audited export, non-public preview URL. **Private
   apps only**; the listed tier waits on the same admission work as everything else.
1. ~~Retention/GC policy for preview vs. archive scopes~~ **Decided:** previews are
   ephemeral — reaped on PR close, and every preview carries an `expiresAt` (default 72h)
   that the platform sweep enforces as the backstop for an abandoned one. Archives remain
   the deliberately-kept case, with one exception (#3314): the fork-before-promote snapshot
   (§4) is a rollback point, not a keepsake, so it is born with an `expiresAt` 30 days out
   (`PRE_PROMOTE_SNAPSHOT_TTL_MS`) and the same sweep reaps it. Without one they never went:
   a fleet with frequent migrating promotes had a full copy of each tenant's data for every
    promote it ever made. (Since K-79 most of those copies are backups in the platform's store, with
    the same 30 days, and only an install pinned to a jurisdiction still gets the fork.) Staff pin
    one worth keeping with `PUT …/scopes/:s/expires-at`
    `{ "expiresAt": null }`. A copy made through an app's deployment carries that expiry while
    it is half-made, whatever its caller asked for, so one that never finishes is reaped too; a
    manual snapshot asked for without an expiry has it cleared once the copy is whole.
2. Masking: declarative per-app redaction rules, or a generic PII-column sweep?
   **Partly answered (#1034):** the sweep stays generic and name-based, but it now
   *pseudonymizes* rather than blanks — a PII cell gets a deterministic fake value of
   the right kind (`HMAC(exportSalt, value)` → a name, an email at a reserved domain, a
   phone that keeps its country code), so the same real value reads the same in its own
   row, in every event payload that quoted it, and in the timeline. That is what makes a
   masked pull usable as a preview instead of a page of `[masked]`. It is
   **pseudonymization, not anonymization** — rare combinations, amounts and dates still
   re-identify — so none of §6's gates relax. Free text and national identifiers keep
   `[masked]` (a hash cannot invent a sentence, and a generated personnummer may belong
   to a real person). The claim that a pseudonymized dump is still a *working scope* is
   held by `demos/meridian/test/masked-round-trip.test.ts`: a real seed is exported,
   pseudonymized, imported into a fresh scope and read back through the app's own
   operations, so a fake that breaks `importScope`, throws at a published module seam, or leaves a
   derived search index pointing at the real name is a red build rather than a discovery
   on someone's laptop. **Widened (#1369):** a person-ish role label — `party_label`,
   `signatory_label`, and the `parties[].label` a fat payload spells them as — now reads
   as PII, which is what a masked pull was missing on the module tables and the spine;
   §6 states the coverage and the salt's per-export default. Still open underneath:
   per-app declarative rules, driven by `erasable` on `defineEntities` rather than
   by a column-name regex — the standing answer to "the heuristic only knows names".
3. Does a same-scope **code-only canary** (§2, top row) earn a `hostnames.vertical_version_id`
   override, or do we always fork? (Override reintroduces the "code B on data A" hazard unless
   guarded on `migration_digest` equality — leaning: always fork.)
4. ~~§9 trust line~~ **Decided (2026-07-25):** platform scope-storage-lifecycle authority
   (`snapshot`/`delete-scope` over `/internal`) is accepted as an extension of
   `provisionInstance` — infrastructure, not domain; no per-app opt-in.
5. Cross-version preview: the dump transits the control plane between deployments — encrypted in
   flight, never at rest? Its own residency review under §6.
6.5. ~~Should the documented workflow ship as a generated CI file?~~ **Decided: yes** (#509
   open question 3). The recipe is a *generator*, not prose — `deployWorkflowYaml` in
   `@substrat-run/contracts`, written by `substrat init --ci github` and by the dashboard's
   one-click setup, with the PR sticky-comment bodies rendered from that same module so the
   CI-written and platform-written comments are byte-identical. What forced it: the first
   hand-written workflow pushed `--version 0.1.<run number>` on every run, claiming a real
   registry coordinate each time. The version-label discipline is load-bearing and completely
   undiscoverable from `--help`, so it has to be generated rather than written up. The PR
   preview stays sticky per tag (rebound on every push); an opt-in per-build preview is a fresh
   clean room bound once, so every build is addressable at an immutable URL even though the PR
   URL moves under the reader.
6. ~~Needs a decision-log number in [master-plan.md](../master-plan.md).~~ **Done: D-43**
   (per-PR previews). The broader snapshot/fork machinery this doc describes is tracked by
   D-36/D-37 and the §9 "what this makes the build" list, most of which has shipped.
