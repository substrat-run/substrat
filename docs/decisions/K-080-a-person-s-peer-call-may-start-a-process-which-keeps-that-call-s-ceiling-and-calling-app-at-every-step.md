---
id: K-80
date: 2026-12-11
layer: kernel
title: "A person's peer call may start a process, which keeps that call's ceiling and calling app at every step"
status: accepted
aliases: []
amends: ["K-77"]
tracking: ["#3475"]
---

# K-80 — A person's peer call may start a process, which keeps that call's ceiling and calling app at every step

> **Decided by the owner on 2026-12-11**, choosing option (a) of three for row 16 step 3
> ([target-architecture.md](../target-architecture.md) §6, D-90: a queued write in another app that
> waits). It amends one sentence of K-77, *"A call made under an impersonation session or a
> delegation may not start one"*, for one kind of delegation. What is built is in
> [target-architecture.md](../target-architecture.md) §6, and only there.

**A person's call that arrives through another app as a peer call may start a process.** That is a
delegation that names the calling app (`via`) and carries the person, the shape a queued write in
the calling app's journal takes when it is delivered (D-89, D-90). The receiving app cannot tell a
queued write from a direct peer call made for the same person, and need not: both carry the same
delegation, so both may start one. Every other call that is not the person's own still may not
(`process_start_not_own`): an impersonation session, a delegation that names no calling app (an MCP
client's), a call held to reads (D-96), and a call asking who a person is.

**The run keeps the terms the call was made under, and every step re-applies them.** The run stores
the delegation's actor, its ceiling (the delegated keys) and the calling app, never a token. Each
step of the starter's runs through the person's door under that delegation, as the call itself did:

- the person's own holdings in this app, capped by the ceiling, so a step outside the delegated keys
  is refused as the call would have been;
- the calling app admitted at the peer door on every step, declared and switched on, so the
  operator's peer switch stops the run's steps as it stops the app's calls;
- K-77's re-check before every step, unchanged: a starter who no longer holds the start key fails
  the run.

**What the call carried for itself is not kept.** The roles another app answered about the person for
one call (D-96) hold for that call alone, so a step holds what the person holds here. A start whose
key the person holds only through them is refused, as a capability's mint is (D-96), rather than
started to fail. A later step that needed them fails, as a refused check does.

**The terms are part of whose run it is.** A start under one set of terms does not join a live run
started under another, even by the same person: the person starting directly would otherwise take
over a run held to an app's ceiling, or an app join one that has none. It is refused as a start by
someone else is (`process_started_by_another`).

**An approval step is still the approver's.** The approver acts on their own, through their own door,
whoever started the run. Erasing the starter clears the kept terms with the rest of what names them.

## Why

K-77 refused a delegated start because its steps would have run with the person's whole grants, past
the ceiling the delegation set, and nothing would have followed the session or the delegation into
them. That reason is about what the steps run under, not about who asked. Keeping the terms on the run
answers it: each step is decided exactly as the call was, so a process started through an app can do
no more than that app could in one call, and stops when the person's access or the app's admission
does.

Without it, a write another app queues for a person (D-90) could never wait on anything: the target
could only answer done or refused, and an approval, a hold or an outside answer would be out of reach
for every write that crosses apps.

## Options considered

- **(a) The run keeps the delegation's ceiling and actor and re-applies them at every step.**
  Chosen. The steps run as the person, narrowed to what the calling app was trusted with, which is
  what the person asked that app to do.
- **(b) The process runs as the calling app, each step re-admitted at the peer door.** Rejected for
  the reason K-77 gave for "steps run as the app": the steps would outlive a revoke of the person.
- **(c) A queued peer write never waits; the target answers done or refused only.** Cheapest, and it
  leaves D-90's "the target answers accepted" unbuilt.
