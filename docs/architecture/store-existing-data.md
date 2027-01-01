---
status: accepted
layer: plan
description: What happens to the store objects that exist when a store driver's code moves into a loaded isolate (D-70) — the options for their data, what each risks, how each is undone, and the recommendation the owner decides on.
---

# The stores that exist when a driver moves into its own isolate

> **Target architecture — this document describes one part of the target.** Whether D-70 is decided,
> and how much of it is built, is in [target §2](../target-architecture.md#2-inside-an-app-scope-worker-store).

A store script is one per (driver, app), and its entry decides where every one of its objects keeps
the driver's data. Under the entry that imports the driver, which is every store script uploaded
with the control plane's `STORE_LOADED_ISOLATES` off, the driver's tables are in the object's own
database, beside the platform's nonce, fence and alarm rows. Under the supervised entry
([D-70](../decisions/D-070-a-store-driver-s-code-runs-in-its-own-loaded-isolate-outside-the-verifier-with-no-network.md)),
they are in the facet `driver`, a database of its own that the supervisor's isolate never reads.
Neither entry serves the other's object: the supervisor refuses an object whose own storage holds
anything without its marker (`_substrat_store_supervised`), and the importing entry refuses one with
it. The marker is never cleared.

With the switch on, only a script's first upload takes the supervised entry, so every object it
serves is new. A script that exists keeps the importing entry, and its objects' data stays where it
is, read and written as today. Its isolation keeps resting on the reviewed release under
[D-67](../decisions/D-067-the-graph-driver-is-admitted-under-a-reviewed-release-isolation-lift.md)'s
lift. This document is the plan for those scripts.

> **Decided by the owner, 2026-12-24: option 1**, with the deletion of a store script whose app has
> nothing left built beside it ([D-101](../decisions/D-101-existing-store-scripts-stay-where-they-are-and-one-whose-app-has-nothing-left-is-deleted.md)).
> Options 2, 3 and 4 are not built. The deletion is the store-script retention below, behind a switch
> that is off.

## Before choosing: count them

The decision is only as large as the set it covers, and nobody has counted it. A person with read
access to the dispatch namespace lists the store scripts (`substrat-store-<driver>-<app>`) whose
settings carry no `SUBSTRAT_STORE_ISOLATION=loaded`, which writes nothing. For each, the scopes of
the app that has it installed and `substrat.size` per object say how much data it holds. A size read
is a call through the importing entry, so it spends a nonce and leaves one more key in each object it
measures, as any call does. Under that entry this changes nothing anyone reads, but it is a write.

## What the code does today, whichever option is chosen

Three facts bound every option below.

- **The supervisor takes only a blank object.** Its check (`SubstratStoreObject.#serves()`,
  `packages/control-plane-api/store-entry/supervisor.ts`) refuses an object without its marker that
  holds any KV key or any table other than the runtime's own. The importing entry keeps every nonce it
  spends as a KV key in the object (`spendStoreNonce`, `store-entry/verify.ts`), and a call forgets
  only expired ones before writing its own. So every object the importing entry has served even once
  holds a key for good, and the supervisor refuses it, empty of data or not. A driver that creates its
  schema when it starts leaves tables with no rows as well, which the check also refuses.
- **Nothing takes a script back to the importing entry.** The ensurer keeps a script that records
  `SUBSTRAT_STORE_ISOLATION=loaded` supervised whatever the switch says (`store-script.ts`, the
  `supervised` choice in `scriptEnsurer`), so that a facet's data is never left behind an entry that
  cannot read it. No rollout, rollback or fleet rebuild uploads `entry.ts` over a supervised script.
  And the importing entry refuses an object that carries the supervisor's marker, which is never
  cleared.
- **Only the store-script retention deletes a store script.** A script is one per (driver, app), so
  neither a tenant's deletion nor an uninstall reaches it. Until D-101 nothing removed one; the
  retention below is the one path that does, and it is off unless `STORE_SCRIPT_RETENTION` is set.

## The options

### 1. Leave them where they are (recommended)

Existing scripts keep the importing entry. New scripts are supervised once the switch is on. A
rollout, a rollback and the fleet rebuild treat each script by the entry it records, as they do now.

- **Data at risk:** none. No row is read, copied, moved or hidden by this option.
- **Way back:** nothing to undo.
- **Cost:** the platform keeps both entries, both kinds of canary and both build paths for as long as
  one existing script stays. D-67's lift cannot be withdrawn while any does, so the graph driver's
  registration keeps naming it beside D-70. An existing script's separation between tenants stays as
  strong as the reviewed release, which is what holds today.
- **Does not end by itself.** With today's code an existing script stays for good, since nothing
  deletes a store script. It ends only if one of two things is built: a deletion of a store script
  once no install of its app remains anywhere (new code, and a deletion of data, so a decision of its
  own), or option 3 for that script.

### 2. Switch over the scripts whose objects hold no data

Under the driver's exclusive hold, every object the script serves is measured, and only if none holds
data is the script rebuilt with the supervised entry. **With today's code this does not work, and it
is not one switch:** the measuring itself is a call that spends a nonce, and every object that has
ever been called is refused by the supervisor whatever it holds (see above). Rebuilt as things stand,
the script's every object would be served by nothing.

To make it work, three pieces of new code are needed:

- **A wider check in the supervisor.** `#serves()` would have to admit an object whose only KV keys
  are the platform's own (spent nonces, the D-71 fence, the alarm and the object's name) and whose
  other tables hold no rows, and then write its marker. The risk is that the check is what keeps the
  supervisor from serving an object whose data it cannot see. Widening it means platform code judges
  a driver's storage to be empty: a KV key or a table it misreads as the platform's or as empty is data
  the driver then never reaches again, behind a marker that is never cleared. It must also keep the
  fence and the nonces it finds, or a fenced object would answer again and a spent envelope could
  be replayed. It changes the check for every object of every supervised script, not only these, so
  it needs the same workerd coverage the check has now.
- **A size walk that holds writes off.** The exclusive hold stops pushes and rollouts, not a tenant's
  calls. A write that lands between an object's size read and the rebuild leaves rows the wider check
  refuses, so the object is served by nothing until the way back.
- **A way back that exists.** Going back needs an override in the ensurer (or an upload outside it)
  that puts the importing entry over a supervised script, which the code refuses today. It works only
  for objects the supervisor has not yet marked. An object it has served keeps its later writes in its
  facet, which the importing entry cannot read, so going back for it needs a copy out of the facet,
  option 3's move in the other direction, plus a way to clear the marker.

- **Data at risk:** none is deleted. A misjudged or raced object is served by nothing until the way
  back is taken, and writes made under the supervisor are lost by going back unless copied out.
- **Way back:** none today. Counted in the cost above.
- **Cost:** the wider check, the held walk and the way back, all new, for stores that hold no data,
  which are the stores where leaving them (option 1) costs least.

### 3. Copy each object into a new supervised object, then move the app over

A second script per (driver, app) is uploaded with the supervised entry under a new name. Its objects
are new, so the supervisor's check admits them as it is. Each object's data crosses with the paged
store move that backups and restores already use
([D-69](../decisions/D-069-a-store-driver-moves-in-pages.md): `substrat.export-page` from the old
object, `substrat.stage-page` and one `substrat.commit-stage` into the new). The commit is the only
step that changes the new object, and the old object is only read. When every object is copied, the
app's store binding is pointed at the new script, and the old script is kept, unserved, for a
retention period the owner sets.

- **Data at risk:** writes made after an object's copy and before the binding moves. Either the app's
  store is read-only for that window (one object at a time, or the whole app at once), or the copy runs
  again until two chains read the same revision. A store too large or too busy to give one moment is
  refused (409) after `STORE_MOVE_ATTEMPTS` chains, five today (`store-move.ts`), and is not moved.
  Nothing is deleted: the old object holds everything it held until the retention period ends, and
  deleting it is a separate decision.
- **Way back:** point the binding back at the old script, which still runs the importing entry and was
  never written to. Writes made in the new objects since the move are lost unless they are copied
  back, which is the same paged move in the other direction. The old script needs no rebuild, so the
  ensurer's rule above does not stand in the way.
- **Cost:** none of it is built. It needs a second store script name per (driver, app), a binding that
  can name either script and be pointed back, a read-only window or a catch-up loop, a per-app record
  of which script is live, twice the storage during the retention period, a canary, a rollout and a
  revoke that read both scripts, and a deletion of the old script after the retention period, which is
  a decision of its own. A store that holds data in the driver's KV storage rather than its tables
  needs the driver's export to carry it, which D-69 leaves to the driver.

### 4. Copy each object into its own facet, in place (not recommended)

The script is rebuilt supervised. On an object's first call, the platform's wrapper in the loaded
isolate copies the object's old tables into the facet and writes the marker.

- **Data at risk:** the most of the four. The supervisor refuses every such object today, so this
  needs option 2's wider check in a stronger form, admitting an object that does hold data. The copy
  runs inside a call, so a large object passes a call's CPU or memory limit part way and needs a
  resumable copy across calls. All of a script's objects move at once, because the entry is the
  script's. The copy is a raw table copy, not the driver's export, so nothing checks it against the
  driver's own idea of a moment.
- **Way back:** none today. Going back needs the ensurer override option 2 describes, for objects not
  yet called. A called one carries the marker. Its old rows are still in its own database, but writes
  since the copy are only in the facet, so going back loses them unless a reverse copy is built and the
  marker can be cleared.
- **Cost:** the check that admits data, a resumable copy path in platform code that runs inside
  tenants' requests, a partial-copy state per object, the ensurer override, and a reverse copy for a
  way back that does not lose writes.

## Recommendation

**Option 1: leave the existing stores where they are, and count them first.** The supervised entry
exists to keep a driver away from another tenant's object and from the network. An existing store has
been held to that by review since D-67, nothing has shown the review failing, and every move of its
data puts at risk exactly what the move is meant to protect. Option 1 does not end by itself, so the
owner decides with it whether to build a deletion of a store script whose app has no install left.

If the owner wants D-67's lift withdrawn while existing scripts remain, option 3 is the one to build.
It copies rather than moves, needs no change to the supervisor's check, leaves the original untouched
until a separate decision deletes it, and goes back by pointing the binding back. Option 2 needs a
change to the check that every supervised object relies on, and a way back that does not exist, to
gain something only for stores that hold nothing. Option 4 needs all of that and more. Neither should
be built.

Whichever is chosen, deleting an existing store's data is a decision of its own, taken after the move
it follows has been seen to hold.

## The store-script retention (built, off)

The control plane's scheduled pass (`pruneStoreScripts`, `packages/control-plane-api/src/store-script-retention.ts`)
reads the dispatch namespace's app store scripts, a few a pass, and deletes one only when
`storeScriptDeleteRefusal` lets it go. What counts as left, each held by its own test
(`packages/control-plane-api/test/store-script-retention.test.ts`):

| Holds the script | Why |
|---|---|
| Not an app's store script for a registered driver (a canary, another script) | Never the retention's to judge. |
| Production serves the app, or an earlier major does | A served app can be installed at any moment, and the install's store data lands here. |
| A scope of the app in any status but reaped: an install, a preview, a fork, a child scope, one provisioning or restored into, archived, archiving or suspended | Its store data is in this script's objects. |
| A named environment of the app | It serves previews whose stores are here. |
| No backup store to read backups from | Unknown holds. |
| A backup, of a scope the directory still names, with no end or whose end has not passed | A restore lands its pages here. |
| Nothing has held it for less than 30 days | K-84's window for a deleted app's backups and a Durable Object's point-in-time recovery, counted from the last pass that found nothing holding it after the last push, serve, or scope of the app coming or going. |
| The script binds a class besides the platform's store object, or its bindings cannot be read | Nothing above answers for another class. One read a script, and only of one nothing else holds. |
| Another holder holds the driver (a push, a serve, a rollout or a rebuild) or the app (a scope of it coming or going) | Judged again on a later pass. |

The 30-day record is `store_script_quiet` in the directory, one row per script, written only in
`delete` mode under the driver's and the app's exclusive holds. Every push and serve of the app clears
it under the driver's shared hold, and every write that creates or ends a scope of the app (a
provision, an import, a fork, a restore, a preview's delete, a reap) clears it under the app's shared
hold (`withStoreAppHold` in the kernel, taken by both hosts). The exclusive holds exclude both, so
none of them lands between the judgement and the delete, and a scope that comes and goes between two
passes restarts the window as surely as one still there. `report` mode reads only. The delete is
audited as `deleteStoreScript`.

Not read: the backups of a scope whose directory row is gone (a preview deleted outright, a tenant
removed), since backups are listed by scope, and so a backup taken before K-84 gave a deleted scope's
backups an end holds nothing once its scope's row is gone. Nothing of it is lost: a backup's bytes are
in the backup store, not the script. Restoring one provisions a scope, which restarts the window, and
its store pages land once a push or serve of the app has created the script again; the store ensurer
creates a missing script.

The guard trusts the directory to name every scope of the app. On Cloudflare, `listScopes` across
tenants is answered by the directory's copy of the scope rows (K-68 step 3f), the install index read in
shadow only, and the step that stops writing the copy moves this reader first
(`fromInstallIndex`, `app-install-index.test.ts`).

