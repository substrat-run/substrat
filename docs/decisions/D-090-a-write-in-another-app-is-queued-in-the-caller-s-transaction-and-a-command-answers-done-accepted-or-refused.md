---
id: D-90
date: 2026-12-09
layer: plan
title: "A write in another app is queued in the caller's transaction, and a command answers done, accepted or refused"
status: accepted
aliases: []
amends: []
tracking: ["#4025", "#3475"]
---

# D-90 — A write in another app is queued in the caller's transaction, and a command answers done, accepted or refused

> **Proposed 2026-12-09, ratified 2026-12-10**, from [rfc/one-model-for-shipped-code.md](../rfc/one-model-for-shipped-code.md)
> §3 and §5.11. It rests on K-74 (the broker owns a message after commit) and
> on the owner decision of 2026-12-08 recorded on D-85: only an operation declared to wait answers 202.
> What is built is in [target-architecture.md](../target-architecture.md) §3, and only there.
>
> **Ratified 2026-12-10 by the owner, with the recommended answer to each question below.**
>
> **Owner decision 2026-12-11, recorded in [D-96](./D-096-a-call-between-two-apps-runs-as-the-signed-in-person-in-either-direction-and-may-name-the-scope-it-means.md):** a synchronous call that carries the person's
> own token may write directly. It is made by host code while answering that person's request, with no
> transaction open. Every other write across apps is queued, as below.

**A write in another app is always queued.** Module code asks for it in its own transaction, as a
request on the scope's outbox, so a rollback leaves no request. The platform delivers it at least once,
keyed by the request's id, and the receiving app runs its own operation in its own transaction, as the
calling app and on the person's behalf where the dependency says so (D-89). There is never a
transaction across two apps. If the receiver refuses, the caller's change stands, and the caller's own
flow handles the refusal.

**A synchronous call into another app reads.** A peer call made from a worker may reach only an
operation the serving app declares as a query. A command reached that way is refused at the serving
app's door, after a stated release, so a write across apps has one path.

**A command answers one of three ways.**

- **Done**, with the operation's result.
- **Accepted**, with a handle: the request is held and will run, or is running as a process
  (K-77). The handle reads the outcome later.
- **Refused**, with a taxonomy code and the reason, whoever refused: the platform's gate, the binding,
  the receiver's door or its operation.

The answer has this shape from the first version of a command, so that a command can later become a
process without breaking a caller. A query always answers directly: a result or a refusal, never
accepted.

**Over HTTP the three outcomes are the status codes.** Done is a 2xx with the result. Accepted is 202
with a status address, and only from an operation declared to wait (D-85's owner decision). Refused is a
4xx or 5xx problem document carrying the code. An operation that is not declared to wait answers as it
does today.

**The caller learns the outcome without polling.** A settled request is recorded on the caller's own
journal row, and an outcome event is delivered to the calling scope, which a consumer may act on.

## Why

**Two apps are two transactions.** A call that writes in another app from inside an operation either
holds the caller's scope while the other answers, which K-62 forbids and which deadlocks two apps that
call each other, or writes after the caller has committed and loses the request when the caller
crashes between the two. Writing the request in the caller's own transaction is the one shape where a
rolled-back change leaves no request and a committed one always has its request.

**The three outcomes are cheap now and expensive later.** A caller written against "done or failed"
breaks when the command becomes a process and starts answering "later". Fixing the shape before any
command waits means no caller has to change when one does.

**One path for a write.** While a command may also be reached synchronously, the queued path is one of
two, and a review cannot tell from a call which guarantees it gets. A synchronous call that only reads
needs none of them.

**Polling a journal is what a screen does, not what a flow should.** An outcome event lets a consumer
in the calling scope react to a refusal in its own transaction, the same way it reacts to anything else.

## Alternatives rejected

- **A synchronous write across apps.** It holds the caller's scope across the network or splits into two
  commits with nothing durable between them. Both lose either latency for everyone or the request.
- **A transaction across apps** (two-phase commit). No transaction spans two Durable Objects, and the
  pure host has nothing to coordinate one with.
- **Fire and forget.** A write that never answers leaves the caller unable to tell a refusal from a
  delay, which is the failure K-74's dead letter exists to make visible.
- **Every command answers 202.** It turns every caller into a poller for writes that finish in
  milliseconds, and the owner decided on 2026-12-08 that only an operation declared to wait answers 202.

## What it changes in the build

- The target answering accepted itself, which is the process's answer (K-77).
- A query declaration a serving app's door reads, and the refusal of a command over the synchronous
  peer call, behind a switch, after every in-repository caller has moved to the queued path.
- The outcome event on settlement, delivered to the calling scope.
- The queue moving from the control plane's drain to the broker (K-74), with the request's id as the
  message id, so duplicates are dropped at every hop.
- A generated client that turns accepted into a wait on the status address, so a screen need not.

## Questions the owner answered

The owner took each recommendation as the answer, ratifying on 2026-12-10.

| | Question | Answer |
|---|---|---|
| Q1 | Is a command reached through the synchronous peer call refused, so a write across apps is always queued? | Yes, behind a switch that is off until the in-repository callers have moved, then on. A read stays synchronous |
| Q2 | Does an ordinary operation's HTTP body change to a `{ outcome, … }` envelope? | No. Over HTTP the status code carries the outcome and the body stays as it is. The envelope is the shape of the queued path and of a peer contract, where there is no status code |
| Q3 | Does a settled queued write deliver an outcome event to the calling scope? | Yes, as connection intents already report back with an outcome event. Without it a caller can only poll its own journal |
| Q4 | Are two queued writes from one scope to one app delivered in order? | Only where the request declares an ordering key, as K-74 says for any message. Unordered by default, so one stuck request does not stop the rest |
| Q5 | Does a refusal by the receiver's operation retry? | No. A refusal settles at once with its code, as built; only a fault (a timeout, a 5xx) is retried. A refusal retried is a refusal repeated |
