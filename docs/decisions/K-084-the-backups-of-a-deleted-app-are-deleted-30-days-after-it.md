---
id: K-84
date: 2026-12-22
layer: kernel
title: "The backups of a deleted app are deleted 30 days after it"
status: accepted
aliases: []
amends: ["K-79"]
tracking: ["#36", "#557"]
---

# K-84 — The backups of a deleted app are deleted 30 days after it

> **Decided by the owner on 2026-12-22:** 30 days, for every way an app ends, the removal of a whole tenant
> included.

**Deleting a scope gives every backup of it an end, 30 days on.** That is the copy its reap took, every
backup a person took of it before, and one that was cut off half-way. It holds for every way a scope ends: the
delete of an app, the reap of an install and of its child scopes, the reap of a tenant, the delete of a
fork or a preview, and the sweeps that do each of these on a schedule. A promote's safety copy (K-79)
that would go sooner keeps its own end.

**The end is filed after the scope's data is wiped and before the directory records the scope gone.** A
delete that is refused earlier leaves the backups of a living app as they were. One that fails while filing
them leaves the scope there to be asked for again, and asking again moves no end that was filed. It is filed
once more after the directory's record, for a backup that was still being taken; if that fails, the answer
says that the delete took effect. Where a self-hosted control
plane holds the scope itself, the wipe and the record are one step, so there the end comes before the wipe.

**A living app's backups are as before.** One that a person took has no end, and an operator may choose a window for all of
them (#557). For a deleted app the sooner of the two holds.

This replaces one sentence of K-79, that the copy a reap leaves has no end.

## What does not change

- A tenant's reap takes no backup unless staff ask for one. Backups taken before it end after the same 30 days.
- Until its end, a deleted app's backup restores into a new scope of the same tenant.
- Backups of apps deleted before this was built have no end. Finding and ending them is a step of its own.

## Why

The dashboard said that a deleted app's data was deleted, and its backups stayed for good: no window was
set, a backup had no end, and no route deletes one. The copy a reap takes is there for the delete that was a
mistake. That is a reason to keep it for a while, not for ever.

Thirty days is what a promote's safety copy gets, and what a Durable Object's point-in-time recovery
reaches back. Deleting the copies at once would remove the only way back from a mistaken delete, since a reaped
scope has no other.
