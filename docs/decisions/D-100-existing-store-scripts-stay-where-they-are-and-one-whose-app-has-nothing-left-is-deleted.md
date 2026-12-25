---
id: D-100
date: 2026-12-24
layer: plan
title: "Existing store scripts stay where they are, and one whose app has nothing left is deleted"
status: accepted
aliases: []
amends: ["D-70"]
tracking: ["#4596"]
---

# D-100 — Existing store scripts stay where they are, and one whose app has nothing left is deleted

> **Decided by the owner, 2026-12-24:** option 1 of
> [store-existing-data.md](../architecture/store-existing-data.md), with the deletion it leaves open
> built. What is built is in [target-architecture.md](../target-architecture.md) §2, and only there.

**A store script that exists when D-70's switch is turned on keeps the entry that imports the
driver, and its objects' data stays where it is.** No object is measured, copied, moved or rebuilt
supervised. Only a store script uploaded for the first time with the switch on is supervised. Options
2, 3 and 4 are not built.

**A store script whose app has nothing left that could need it is deleted, so the next push of the
app builds a new one** (supervised, once the switch is on). Deleting a script deletes its objects,
their storage and their point-in-time history, and nothing brings them back. So it is deleted only
when all of these hold, read under two exclusive holds: the driver's, and the app's (`app:<slug>`,
in the same hold table):

- It is an app's store script for a registered driver, never a canary.
- Production does not serve the app, and no earlier major of it is served.
- No scope of the app is left in any status but reaped: no install, preview, fork, child scope, scope
  being provisioned or restored into, archived, suspended or being archived.
- The app has no named environment.
- No backup of a scope the directory still names can still be restored, and the backups can be read
  at all. Backups are listed by scope, so a backup of a scope whose row is gone is not read (see below).
- Nothing has held it for 30 days. The directory stores no reap time, so a pass that finds nothing
  holding a script records when, and the 30 days run from there. That record is cleared by every push
  and serve of the app (under the driver's shared hold), by every write that creates or ends a scope of
  the app (a provision, an import, a fork, a restore, a preview's delete, a reap, under the app's shared
  hold), and by a pass that finds a hold. So the window counts from after the last scope came or went,
  even one that came and went between two passes, which judge a few scripts each. Thirty days is K-84's
  window for a deleted app's backups, and the reach of a Durable Object's point-in-time recovery.

The app's hold is per app rather than the driver's, so a store rollout, which holds the driver for
minutes, never stops an install. A scope write that meets the retention's exclusive hold tries again
for a few seconds and is then refused (`conflict`); the retention holds one app for seconds.

It is behind a switch that is off (`STORE_SCRIPT_RETENTION`): `report` only reads and says what holds
each script, `delete` deletes. A deletion is audited as `deleteStoreScript`.

## Why

Every move of an existing store's data puts at risk exactly what the move is meant to protect, and an
existing store has been held to D-67's review since it was uploaded. Option 1 does not end by itself:
without a deletion, an existing script stays for good, and D-67's lift can never be withdrawn. Deleting
a script once its app has nothing left ends option 1 for that script without moving any data.

## What does not change

- A script some app still uses keeps the entry it has. D-67's lift stays while any does.
- A backup's bytes are outside the store script (a backup is a copy of the scope's pages, kept in the
  backup store), so deleting the script loses none of them. A backup the retention does not read, of a
  scope whose row is gone or one taken before K-84 gave a deleted scope's backups an end, can still be
  restored: the restore provisions a scope, which takes the app's hold and restarts the window, and
  its store pages land once a push or serve of the app has created the script again (the store
  ensurer creates a missing script). A backup with no end of a scope the directory still names, even a
  reaped one, keeps the script for good.
- The guard trusts the directory to name every scope of the app. On Cloudflare that answer is the
  directory's copy of the scope rows (K-68), and the step that stops writing the copy moves this reader
  first.
- Each control plane deletes only in its own dispatch namespace.
