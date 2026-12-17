---
id: K-81
date: 2026-12-12
layer: kernel
title: "A queued call from another app may start a process, which runs each step as that app and stops at the next step once its grant is revoked"
status: accepted
aliases: []
amends: ["K-77"]
tracking: ["#3475"]
---

# K-81 — A queued call from another app may start a process, which runs each step as that app and stops at the next step once its grant is revoked

> **Proposed 2026-12-12, ratified 2026-12-16**, as step 3 of D-90's queued write (a write in another
> app is queued in the caller's transaction and answers done, accepted or refused). It widens who may
> start a process, so the owner decided it. What is built is in
> [target-architecture.md](../target-architecture.md), and only there.
>
> **Owner's answer, 2026-12-17 ([#4732](https://github.com/substrat-run/substrat/issues/4732)).** The
> queued-call mark is proven by the platform's signed envelope: it rides the target the envelope signs. An
> unsigned header never proves it, and the mark's header is not in `WIRE_UNSIGNED_HEADERS`. Built in
> [#4748](https://github.com/substrat-run/substrat/pull/4748). That is the proof where the envelope is what admits the call, and a header sent alone is
> stripped there. In `dual` beside a valid legacy platform credential the headers pass as sent, so on that
> path the credential proves the call, its mark included.

**K-77 named two starters: a person, and the app itself for a process the system starts.** A call from
another app was neither, and the kernel refused it (`job_start_not_principal`). This record adds a
third: **another app, on a call the platform delivers from that app's queue** (D-90). The run records
who started it as `vertical:<slug>@<scope>`, the calling app and the scope it called from. That form
never reads as a person's id, since neither a slug nor a ULID holds `:` or `@`.

**Only a queued call may start one.** The platform marks the calls it delivers from a caller's queue,
and only those. A synchronous call from another app that tries is refused
(`process_start_not_queued`): its caller holds a connection open and has no way to follow a run. A call
asking who a person is (`asks: 'person'`, D-96) is refused too (`job_start_asks_person`). It may ask the
person contract's questions and nothing more.

**Each step runs as the calling app, through the same door its call came in by.** Before every step
the kernel checks again that the app still holds the start key here, and that the app is still
admitted at the peer door: declared, switched on, and granted the key. A refused check fails the run
and ends its hold, as it does for a person. Compensations still run as the app that owns the process,
on the starter's behalf (K-77).

**The status address answers the calling app alone, and only for its own run.** It never answers a
person for a run another app started, not even one who holds the start key on the held entity. The
run is the calling app's work, and K-77's Q4 answer covers a person's run. The platform follows the
run there. The caller's answer stays `accepted`, with the request id as its handle, until the run
ends. Then it settles `done` with the run, or `refused` when the run failed or can no longer be read.
The platform stops following after the longest a process may hold (K-77's Q3, 14 days) and a day
besides.

## Why

**A revoke takes effect at the next step.** K-77 runs each step as the person who started it, so that
a person who loses a role stops being able to act. The same property is wanted for an app: an owner who
turns another app's access off, or takes back a key it was granted, expects that app's work in their
scope to stop. Running the steps as the calling app, re-checked before each one, gives exactly that.

**The target app acting for itself would outlive the revoke.** The alternative (b) was to run the
process as the target app, as K-77 does for a process the system starts. The target app holds every
key its own operations need, so a revoked peer grant would never reach a run already started: the
calling app's access ends, and the work it set going carries on with more rights than it was ever
given. That is the failure K-77 rejected "steps run as the app" for.

**A queued call is the only one that can be followed.** D-90's queue already answers `accepted` and
keeps the intent until it settles. A synchronous call would have to hold its connection for as long as
a process may hold, up to 14 days.

## Alternatives rejected

- **(b) The process runs as the target app.** It outlives a revoke of the calling app's grant. See
  above.
- **Any call from another app may start one.** A synchronous caller cannot follow the run, and a call
  asking who a person is would turn a question into a write.
- **Follow the run by replaying the call.** The recorded answer is kept for a day
  (`IDEMPOTENCY_RETENTION_MS`), and a process may hold for 14. A replay after that runs the operation
  again and starts a second process. The platform keeps the run on the queued intent and asks for its
  status instead.

## What it changes in the build

- The kernel: `ctx.jobs.start` admits an app subject for a process, on a queued call that asks nothing.
  `processStarterSubject` reads `started_by` back into the subject each step is checked as.
- Both hosts: a step of a process another app started runs through that app's peer door. The status
  read answers that app (`appProcessRunStatus`).
- The door: a call carrying the platform's queued mark (`x-substrat-peer-queued`) may start a process,
  and the answer names the run. `POST /internal/vertical-run-status` reads the run for the calling app.
- The drain: a call that started a process stays pending with the run on the intent. Each later pass
  reads the run instead of calling again, and settles the intent when the run ends.

## Questions the owner answered

The owner ratified the record on 2026-12-16, which answers Q1 as recommended, and confirmed Q2 and Q3 as recommended on 2026-12-17.

| | Question | Answer |
|---|---|---|
| Q1 | May another app start a process in a scope at all? | Yes, on a queued call only, running as that app and re-checked at every step, as above |
| Q2 | Who may resolve a step of such a process that needs action? | Nobody, for now. `ctx.jobs.resolve` answers only the person who started a run, so such a run stays parked until its hold lapses (K-77 Q3). Who may resolve one is a follow-up, once a process another app started has needed it |
| Q3 | May a named environment's queued call start one? | Not yet. The router's environment path does not carry the queued mark, so the kernel refuses the start there, as it does today |
