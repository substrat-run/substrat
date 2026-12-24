---
status: proposed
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
lift. This document is the plan for those scripts. **It is an owner's decision, and nothing in it is
built.**

## Before choosing: count them

The decision is only as large as the set it covers, and nobody has counted it. A person with read
access to the dispatch namespace lists the store scripts (`substrat-store-<driver>-<app>`) whose
settings carry no `SUBSTRAT_STORE_ISOLATION=loaded`, and for each the scopes of the app that has it
installed, with `substrat.size` per object. This reads, and writes nothing. If no script holds data,
options 1 and 2 cost the same and the choice is about the future only.

## The options

### 1. Leave them where they are (recommended)

Existing scripts keep the importing entry for their life. New scripts are supervised once the switch
is on. A rollout, a rollback and the fleet rebuild treat each script by the entry it records, as they
do now.

- **Data at risk:** none. No row is read, copied, moved or hidden by this option.
- **Way back:** nothing to undo.
- **Cost:** the platform keeps both entries, both kinds of canary and both build paths for as long as
  one existing script stays. D-67's lift cannot be withdrawn while any does, so the graph driver's
  registration keeps naming it beside D-70. An existing script's separation between tenants stays as
  strong as the reviewed release, which is what holds today.
- **Ends when:** the app is uninstalled everywhere, or its store data is erased under the tenant's own
  deletion, and the script goes with it.

### 2. Re-enter only the scripts whose objects are all empty

Under the driver's exclusive hold, a person (or a tool built for it) reads `substrat.size` of every
object the script serves. Only if all of them are empty is the script rebuilt with the supervised
entry. Otherwise it is left as under option 1.

- **Data at risk:** none is moved, but a write that lands between the size read and the rebuild leaves
  an object the supervisor refuses, because its own storage now holds rows without the marker. That
  object is then served by nothing until the way back below. The hold stops pushes and rollouts, not
  a tenant's writes, so the window exists.
- **Way back:** rebuild the script with the importing entry. That serves every object the supervisor
  has not yet marked, the refused one included, with its data in place. An object the supervisor has
  already served carries the marker and keeps its data in its facet, which the importing entry cannot
  read. Taking that data back out is option 3 run the other way, so after the first served call the way
  back is a copy, not a rebuild.
- **Cost:** a size read per object, which for a script serving many scopes is a walk paged like a
  revoke's. It reaches only stores that hold nothing, so it withdraws D-67's lift for those scripts
  only.

### 3. Copy each object into a new supervised object, then move the app over

A second script per (driver, app) is uploaded with the supervised entry under a new name. Each
object's data crosses with the paged store move that backups and restores already use
([D-69](../decisions/D-069-a-store-driver-moves-in-pages.md): `substrat.export-page` from the old
object, `substrat.stage-page` and one `substrat.commit-stage` into the new). The commit is the only
step that changes the new object, and the old object is only read. When every object is copied, the
app's store binding is pointed at the new script, and the old script is kept, unserved, for a
retention period the owner sets.

- **Data at risk:** writes made after an object's copy and before the binding moves. Either the app's
  store is read-only for that window (one object at a time, or the whole app at once), or the copy runs
  again until two chains read the same revision. A store too large or too busy to give one moment
  refuses with `conflict` after three chains (D-69) and is not moved. Nothing is deleted: the old
  object holds everything it held until the retention period ends, and deleting it is a separate
  decision.
- **Way back:** point the binding back at the old script. Its objects are as they were when copied.
  Writes made in the new objects since the move are lost unless they are copied back the same way,
  which is the same paged move in the other direction, so the way back is a tool that already exists
  rather than a new one.
- **Cost:** none of it is built. It needs a second store script name per (driver, app), a binding that
  can name it, a read-only window or a catch-up loop, a per-app record of which script is live, twice
  the storage during the retention period, and a canary and a revoke that read both scripts. A store
  that holds data in the driver's KV storage rather than its tables needs the driver's export to
  carry it, which D-69 leaves to the driver.

### 4. Copy each object into its own facet, in place (not recommended)

The script is rebuilt supervised. On an object's first call, the platform's wrapper in the loaded
isolate copies the object's old tables into the facet and writes the marker.

- **Data at risk:** most of the four. The copy runs inside a call, so a large object passes a call's
  CPU or memory limit part way and needs a resumable copy across calls. All of a script's objects
  move at once, because the entry is the script's. The copy is a raw table copy, not the driver's
  export, so nothing checks it against the driver's own idea of a moment.
- **Way back:** a rebuild to the importing entry serves the objects not yet called. A called one carries
  the marker. Its old rows are still in its own database, but writes since the copy are in the facet
  only, and are lost by going back unless a reverse copy is built.
- **Cost:** a copy path in platform code that runs inside tenants' requests, a partial-copy state
  per object, and a way back that loses writes.

## Recommendation

**Option 1: leave the existing stores where they are, and count them first.** The supervised entry
exists to keep a driver away from another tenant's object and from the network. An existing store has
been held to that by review since D-67, nothing has shown the review failing, and every move of its
data puts at risk exactly what the move is meant to protect. If the count finds scripts that hold
nothing, option 2 may be run for those as well, inside the hold and only before their first served
call. If the owner wants D-67's lift withdrawn while scripts with data remain, option 3 is the one to
build: it copies rather than moves, leaves the original untouched until a separate decision deletes it,
and goes back with the same tool it goes forward with. Option 4 should not be built.

Whichever is chosen, deleting an existing store's data is a decision of its own, taken after the move
it follows has been seen to hold.
