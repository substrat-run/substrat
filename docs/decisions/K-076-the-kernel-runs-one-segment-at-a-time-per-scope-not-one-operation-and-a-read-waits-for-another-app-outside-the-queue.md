---
id: K-76
date: 2026-12-09
layer: kernel
title: "The kernel runs one segment at a time per scope, not one operation, and a read waits for another app outside the queue"
status: accepted
aliases: []
amends: ["K-6", "K-62"]
tracking: ["#3475"]
---

# K-76 — The kernel runs one segment at a time per scope, not one operation, and a read waits for another app outside the queue

> **Proposed 2026-12-09, ratified 2026-12-10**, as the first of Track C's two records in
> [rfc/broker-and-tenant-isolation.md](../rfc/broker-and-tenant-isolation.md) (§5.1, §5.2, §11), on
> the evidence of [spikes/scope-read-segments](../../spikes/scope-read-segments/README.md). Nothing of it is on `main`: both hosts still run one operation at a time. What is
> built is in [target-architecture.md](../target-architecture.md) §6, and only there.
>
> **Ratified 2026-12-10 by the owner, with the recommended answer to each question below.**

**A scope runs one segment at a time.** A segment is one queued transaction. An operation that writes
is exactly one segment, so K-6's guarantee holds for every write as written: no operation sees
another's half-finished writes, and concurrent read-modify-writes lose nothing.

**A read may wait for another app or an outside service between segments, outside the queue and
outside the storage transaction.** It declares the outward reads it makes. The kernel runs its local
part as one segment, releases the queue, fetches the declared answers, and hands them to the read.
Two shapes are allowed:

- **Local, then outward** (the default). One local segment, then the outward answers are merged. The
  read answers the scope as it stood at the end of its segment.
- **Local, outward, local.** A second local segment runs after the wait. The kernel compares the
  scope's revision across the wait; if it moved, it reruns the local parts with the outward answers it
  already has, at most three times, then once more in one queue slot from those answers alone. If that
  last run would need an answer it does not have, the read answers a retryable `409`, never a guess.
  The permission check is repeated in the second segment, so a revoke committed during the wait is
  honoured.

**A read never answers 202, and a write never waits inside an operation.** A write that needs an
outside answer is a process (K-77). K-62 stands for everything else: no operation awaits an outside
call inside its transaction, and `OperationContext` gains no request/response verb. A segment boundary
is declared, never awaited in a handler.

**What spans an invocation still spans it.** `ctx.now()` is read once per invocation and is the same
in every segment. The count of permission checks that fails an unchecked operation, the invocation's
log line and its trace cover every segment of it.

**Both hosts carry it**, with one shared suite in `packages/contract-tests`, as K-6 itself does.

**What this amends.** K-6's "strict per-scope serialisation" now reads per segment, with an operation
that writes being one segment. K-62's rule is unchanged; this record adds the one wait it allows: a
read's, between segments, outside any transaction.

## Why

**A read that waits inside the queue holds every writer for the remote's whole answer, and two scopes
that read each other deadlock.** The spike reproduced both in workerd. With segments, writes committed
while reads waited, five held reads did not stop thirty writes, and the read cycle answered where whole
operations waited out the call timeout.

**It keeps what K-6 was for.** Writes are still whole. What a reader can now observe is a write
acknowledged while its own read is still in flight, which is a legal order for two calls that
overlapped. Every one of the spike's twelve checks passed, including the negative control: without the
revision comparison the second shape answers torn data, with it the answer is consistent.

**The revision is cheap and already there.** SQLite's `total_changes()` moves on every write and never
on a read, in a Durable Object and on the SQLite adapter's one writer connection. A rolled-back write
moves it too, which reruns a read it need not have: the safe direction.

**The default is the shape that leaks nothing new.** A local, then outward read answers after a revoke
committed during its wait, with data from before it. Today the revoke would wait behind the same read
and the answer would be the same, so nothing is disclosed that was not before. A read that must honour
a revoke acknowledged mid-wait takes the second shape, which checks again.

## Alternatives rejected

- **Keep one operation at a time and do cross-app reads in the worker.** It is today's rule, and it
  works, but the logic and its permission checks move out of the operation into host code, and every
  app writes the merge by hand.
- **Hold the scope for the call.** It puts every other caller behind the remote's latency and deadlocks
  on a dependency cycle. An explicit, short opt-in can be added if a real case appears, refused where
  the other party is on a cycle.
- **An awaiting verb in `OperationContext`.** K-62 declined it because a handler that awaits inside its
  transaction loses the record of what it sent. A declared outward read keeps the wait outside the
  transaction by construction.
- **A snapshot read across the wait.** The scope has no snapshot isolation to offer short of holding
  the queue, which is the thing being avoided.

## What it changes in the build

- A declaration on a read operation naming its outward reads (the dependency's contracts, D-89), and
  the handler's two parts that consume them.
- The kernel's segment runner on both adapters, the revision, the rerun cap and the retryable `409`.
- `ctx.now()`, the unchecked-operation count, the log line and the trace carried across segments.
- A run on the edge, which the spike did not do, including an object reset and a code update during a
  wait.
- Nothing is built until a read needs it; until then cross-app reads stay in the worker.

## Questions the owner answered

The owner took each recommendation as the answer, ratifying on 2026-12-10.

| | Question | Answer |
|---|---|---|
| Q1 | Which shape is the default for a read that waits? | Local, then outward. It leaks nothing that holding the queue would not, and it never reruns. A read that must honour a revoke during its wait declares the second shape |
| Q2 | How does module code declare the wait, given K-62 declined a verb? | A declaration on the operation naming the outward reads, and a handler in two parts: the local part, and a merge that receives the answers. No `await` of a remote inside a handler |
| Q3 | Is there an opt-in that holds the scope for a call? | Not now. Add it only for a named case, with a short deadline and a refusal on a dependency cycle |
| Q4 | Is `ctx.now()` one instant for the whole invocation? | Yes. Rows and events of one invocation agree about when, which is the rule module code relies on today |
| Q5 | When is it built? | At the first read that must cross apps inside an operation, as Track C's process was built for its first flow. The spike is the evidence; the build waits on a consumer |
