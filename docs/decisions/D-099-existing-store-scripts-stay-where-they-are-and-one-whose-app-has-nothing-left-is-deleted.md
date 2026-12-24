---
id: D-99
date: 2026-12-24
layer: plan
title: "Existing store scripts stay where they are, and one whose app has nothing left is deleted"
status: accepted
aliases: []
amends: ["D-70"]
tracking: ["#4596"]
---

# D-99 — Existing store scripts stay where they are, and one whose app has nothing left is deleted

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
when all of these hold, read under the driver's exclusive hold:

- It is an app's store script for a registered driver, never a canary.
- Production does not serve the app, and no earlier major of it is served.
- No scope of the app is left in any status but reaped: no install, preview, fork, child scope, scope
  being provisioned or restored into, archived, suspended or being archived.
- The app has no named environment.
- No backup of a scope of the app can still be restored, and the backups can be read at all.
- Nothing has held it for 30 days. The directory stores no reap time, so a pass that finds nothing
  holding a script records when, and the 30 days run from there, which is no earlier than the last
  reap. Every push and every serve of the app clears that record, and so does a pass that finds a
  hold. Thirty days is K-84's window for a deleted app's backups, and the reach of a Durable Object's
  point-in-time recovery.

It is behind a switch that is off (`STORE_SCRIPT_RETENTION`): `report` only reads and says what holds
each script, `delete` deletes. A deletion is audited as `deleteStoreScript`.

## Why

Every move of an existing store's data puts at risk exactly what the move is meant to protect, and an
existing store has been held to D-67's review since it was uploaded. Option 1 does not end by itself:
without a deletion, an existing script stays for good, and D-67's lift can never be withdrawn. Deleting
a script once its app has nothing left ends option 1 for that script without moving any data.

## What does not change

- A script some app still uses keeps the entry it has. D-67's lift stays while any does.
- A backup's bytes are outside the store script. A restore needs the app served, and a serve puts its
  store script in place first, so a deleted script never strands a backup.
- Each control plane deletes only in its own dispatch namespace.
