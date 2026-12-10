---
id: K-77
date: 2026-12-09
layer: kernel
title: "A write that waits on an outside answer is a kernel process that holds the entity it addresses and runs each step as the person who started it"
status: accepted
aliases: []
amends: ["K-62"]
tracking: ["#3475", "#4030", "#4032"]
---

# K-77 — A write that waits on an outside answer is a kernel process that holds the entity it addresses and runs each step as the person who started it

> **Proposed 2026-12-09, ratified 2026-12-10**, as the second of Track C's two records in
> [rfc/broker-and-tenant-isolation.md](../rfc/broker-and-tenant-isolation.md) (§5.3 to §5.8, §11). Much of it is on `main` already, built on D-85's journal for the assistant's
> approved tool call (the first flow, named by the owner on 2026-12-06), and that code rests on this record. It carries the owner's decision of
> 2026-12-08 that only an operation declared to wait answers 202. What is built is in
> [target-architecture.md](../target-architecture.md) §6, and only there.
>
> **Ratified 2026-12-10 by the owner, with the recommended answer to each question below.**

**A write that needs an answer from another app, an outside service or a person is a process.** It is
a job run (D-85) with a starting person: steps, each committed on its own with its data, the run's
progress saved in the scope's own SQLite. There is no second journal and no outside workflow engine.
An outward call is a message on the outbox in the same transaction as the step that sends it; the
answer resumes the run.

**A process holds the entity it addresses until it ends or its hold expires.** The hold is derived from
the starting operation's declared `permission: { entity, idFrom }`; `holds` names any other entity. It
is a marker in the scope, checked by the kernel at every write: an event about a held entity, or a
change to its rows, from anything but the run's own step, is refused `conflict`. The entity's lifecycle
decides what passes: the operations its waiting state admits run, with their own checks and
transitions. Reads never hold. Every process declares how long it may hold.

**Each step runs as the person who started it, re-checked before every step.** The run stores who they
are, never a token. A refused check fails the run and ends its hold. An approval step runs as the
person who approves it, who is never the starter. A process the system starts (a schedule, an event)
runs as the app. A call made under an impersonation session or a delegation may not start one.

**A process that fails undoes what it did.** A step with effects may declare a compensation; on a final
failure the kernel runs the compensations of the completed steps, last first, as the app on the
starter's behalf, so a revoked role never stops the cleanup. Both are in the log. A step whose repeat
is not safe and whose outcome is unknown is not guessed: the run is marked **needs action** and waits
for a person. After a hold has lapsed a process undoes nothing more and says which steps it left.

**The version is checked on resume.** If a write the hold admitted changed the held entity since the
step that took the hold, the process takes its failure path instead of going on over it, and a
compensation that would overwrite that write is not applied but recorded as needing action.

**It answers 200 or 202.** An operation declared to wait answers 200 with its result when its process
ends within the wait, and 202 with a trace id and a status address otherwise. A caller may ask for
202 at once (`Prefer: respond-async`) or for a different wait (`Prefer: wait=N`, within the platform's
limit). Every other operation answers as it does today. Over a queued write, 202 is D-90's accepted.

**A process belongs to the definition version it started on**, as a job run does (D-85): a release
that does not bump the definition lets it continue on the new code; one that bumps it keeps the old
definition's code until its runs end; a structural change without a bump is refused.

**What this amends in K-62.** K-62's attempt committed before a request leaves is this record's
process, written by hand. It stays valid for the regulated register it was written for; a new write
that waits is a process. One-model §7.6's lean that Cloudflare Workflows runs processes is replaced.

## Why

**A saga gives atomicity through compensation and no isolation.** While a booking waits on billing,
another write can move it, cancel it or confirm it twice, and holding the scope is not available for a
wait of minutes or days. Holding the one entity the process addresses, with the lifecycle deciding what
still passes, is the narrowest lock that keeps the process's premise true, and it is derived from what
the operation already declares, so the author writes nothing.

**The person who started it is who acts.** A process that runs as the app after a long wait acts with
rights its starter may have lost. Re-checking the starter at every step makes a revoke take effect at
the next step; running compensations as the app keeps a revoke from leaving half a process behind.

**One journal.** D-85 decided that what is running and why it stopped has one answer. A process is a
job run with a person, a hold and an answer added, and the steps commit with the outbox, which an
outside engine cannot do.

**Workflows failed its own test.** The spike (`spikes/workflows-wfp`) found Workflows fails the rule
one-model §8 set for keeping it, and the pure host (dev, CI, self-host, escrow) has no Workflows.

**202 only where declared.** A caller written against an operation that answers 200 must not start
receiving 202. The owner decided on 2026-12-08 that the declaration is what allows it.

## Alternatives rejected

- **Cloudflare Workflows.** Fails one-model §8's rule, does not commit with the outbox, absent on the
  pure host.
- **K-62's hand-written attempt for every case.** Every engine then writes its own ordering, holding and
  cleanup, and none of them shows in one place.
- **Steps run as the app.** One-model §7.6's lean; replaced by the broker RFC §5.7 because it outlives a
  revoke.
- **Lock the scope while waiting.** Every other operation stands still for minutes or days.

## What it changes in the build

- The answer: 200 or 202 with a status address, for an operation declared to wait, with `Prefer`.
- The resume version check switched on by default, then the switch removed.
- The generated skeleton (before, call, after) and the release check comparing steps with the model
  (broker RFC §5.8).
- A deployed host registering the assistant's approved-call handler, the first flow.
- A step's writes stamped with the starting call's trace (D-92).

## Questions the owner answered

The owner took each recommendation as the answer, ratifying on 2026-12-10.

| | Question | Answer |
|---|---|---|
| Q1 | How long does a declared operation wait before it answers 202, and how far may `Prefer: wait=N` stretch it? | 5 seconds by default, at most 25. A request that stays open longer runs into the edge's own limits and buys nothing a status address does not |
| Q2 | Is the version check on resume always on? | Yes. Switch it on in every environment once a deployed host runs a process, then remove the switch. A process that overwrites a change it did not see is the failure the hold exists to stop |
| Q3 | What is the longest a process may hold an entity? | The declaration is required, and the platform caps it at 14 days, the dead letter's retention (K-74). Past it the hold lapses as it does today: others may write the entity again, and the process undoes nothing more |
| Q4 | Who may read a process's status address? | The starter, and whoever holds the start key on the held entity. Never another tenant, and never by a bare id |
| Q5 | Does K-62's register attempt move onto a process? | No, not now. It is regulated and works; it moves only if it needs something a process adds |
