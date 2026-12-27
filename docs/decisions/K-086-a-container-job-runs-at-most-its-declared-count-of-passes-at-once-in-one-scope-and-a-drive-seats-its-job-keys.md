---
id: K-86
date: 2026-12-24
layer: kernel
title: "A container job runs at most its declared count of passes at once in one scope, and a drive seats its job keys"
status: proposed
aliases: []
amends: []
tracking: ["#3823"]
---

# K-86 — A container job runs at most its declared count of passes at once in one scope, and a drive seats its job keys

> **Proposed on 2026-12-24.** The owner asked for a declared `maxConcurrent` with a platform default, and for job keys
> re-seated on a promote, on the builder's recommendation. Counting per scope, and the numbers, are the builder's.

**A container-placed job declares how many of its passes may run at once in one scope**: `maxConcurrent` on its
placement in `substrat.jobs`, an integer from 1 to 50. A job that declares none gets five. A release from before
the field reads as five.

**The count is the scope's own.** A pass counts the job's other runs in its scope that hold a begun lease running
past the store's now. It counts after its pass began (BEGIN) and before its container starts. With the count at
the cap, the pass waits as a door's "not now" waits (#1834): no attempt, no error on the run, parked until a
slot is free (below). A pass whose container died stops counting when its lease ends, so a slot is never held by nothing. Two
drives beginning passes together can both wait. Neither can start a container the cap has no room for, because
the second to count sees the first, whose BEGIN came before either count.

**Every drive seats the job keys of the modules its scope runs**, before any pass runs, with the statement a
provision seats them with (`seatScopeTuple`). A missing key is created, a revoked one stays revoked, and a module
switched off on the scope gets none. It seats only what the running code declares, which is what the scope's
next reconcile would seat.

**The wait is ordered, costs nothing, and ends by the pass that frees the slot** (built since, #3823 item 1). A
pass at the cap leaves its run in its job's queue: `queued_at` on the row (a nullable column, empty on every run
already there) says it waits, and its `next_attempt_at` is an hour out (`JOB_RUN_PARK_MS`), so no drive meets it
and nothing is written for it while it waits (it was written a minute ahead on every look before). The order is
the runs' ids, which both adapters mint in order: a pass is admitted only when the passes running and the older
runs still to start, due or waiting, leave it a slot. Every write that ends a container pass (a commit, a
failure, an exhausted run, a pass killed at its deadline) makes due, in the same transaction, the oldest waiting
runs that fit the slots free then, one for each, counting those already due, so two ends that meet start no more
than the cap, and a cap a promote lowered lets the passes running finish. A pass whose container died ends no
write, and its slot is found by the scope's one look before each drive (a count, and a write only when a slot is
free and a run waits). The hour is the bound: a run always comes due by itself, so code that does not know the
queue (an app rolled back), a job a promote removed or took its container from, and a host with no launcher meet
it as any run that comes due, and run it or end it with today's words. A run that cannot be driven holds nobody
up: the count takes runs that are running, unleased and due or waiting, and every run of one job is placed,
declared and switched on or off alike. A scope object that predates the slot (or an older supervisor in front of
it) is asked how many run, as before, and parks nothing. A job that declares nothing is capped and ordered the
same way, at five.

## What does not change

- The provision and the reconcile still seat the job keys. The drive's seat only closes the window before them.
- A pass's authority is still its job's keys over the whole scope (#3823 item 2 is not this).
- A job run's lease, takeover, attempts and terminal record are as before.

## Why

A 500-episode import started 500 runs, and each held a container for up to an hour. The RFC
(`rfc/container-passes.md` §4) asked for a cap per (tenant, app) and left open which object counts it. A count in
the scope needs no new object, table or column, and it cannot leak: a slot is a lease, and every lease ends. A
tenant with one install of an app, the case that asked, is capped exactly. A tenant with several scopes of one
app gets the cap in each of them. A count across scopes needs an object that every one of them asks, and a slot
that one of them can lose. That stays RFC open question 1.

The seat closes a window in which work ran twice. An install that gained a job, or a job a key, on a promote held
none of its keys until its reconcile landed. On the pure host that was never, short of a re-provision. A pass in
that window had its file writes refused, which was charged as an attempt, and its retry ran the pass's work again.
