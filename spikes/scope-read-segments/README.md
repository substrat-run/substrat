# Segments: a read that waits outside the scope's queue (the spike)

Evidence for [#3475](https://github.com/substrat-run/substrat/issues/3475), the half of Track C in
[broker-and-tenant-isolation.md](../../docs/rfc/broker-and-tenant-isolation.md) (§5.1, §5.2) that
[target §6](../../docs/target-architecture.md#6-waiting-segments-and-processes) calls segments. It
asks one question: **can a read wait for another app or an outside service outside the scope's
queue, and keep the guarantees of
[K-6](../../docs/decisions/K-006-strict-per-scope-serialization-structured-clone-stub-boundar.md)?**

Only the findings are kept here (D-82). The experiment ran from commit `1eec2987e` (full sha
`1eec2987ee36324a552973021d26cbbacdd2b06d`), on the branch `ao/substrat-703/scope-read-segments-code`,
which holds nothing else. The paths named below (`src/scope.mjs`, `run.mjs`, `run-output.txt`) are
in that commit, not in this tree.

**The short answer.** Yes, for reads, in local workerd. Three conditions:

1. The wait has to be outside the queue **and** outside the storage transaction. Today's shape
   awaits inside both, and holds every writer for the remote's whole answer time.
2. "Local, then outward" needs nothing more. Its answer is the scope as it stood at the end of its
   local segment, which is one moment, with no rerun.
3. "Local, outward, local" needs a revision to compare across the wait. Without one the answer
   tears. SQLite's `total_changes()` serves as that revision in a SQLite-backed Durable Object.

Writes stay whole operations, and K-6's own property (concurrent read-modify-writes lose nothing,
a failed write leaves nothing) holds unchanged while reads wait outside. What changes is K-6's
wording: the scope runs **one segment** at a time, not one operation, and an operation that writes
is one segment. The stub-boundary half of K-6 is untouched, since a remote answer crosses an RPC
boundary as a copy either way.

## Method

One script on Miniflare `4.20260730.0` (workerd `1.20260730.1`), macOS arm64, 2026-12-06, at a
load average of about 5 to 7. Three full runs on the same day, each passing every check it had.
Between them two checks were added: the cycle, and a split of the cached-rerun check after two
single-check runs never reached the one-slot fallback (what that showed is below). The tables are
from the third run. Two Durable Object classes:

| Object | Stands for |
|---|---|
| `ScopeDO` | A scope. Every operation runs as `packages/adapter-cloudflare/src/scope-do.ts` runs one: on a per-scope `OperationQueue` (copied from `serialization.ts`), inside `ctx.storage.transaction(async …)`. A **segment** is exactly one such queued transaction |
| `RemoteDO` | Another app or an outside service. A call can be held until the driver releases it |

The checks run inside workerd, in the script's own `fetch`. Every ordering comes from a
handshake: the driver waits until the remote reports a call held, then sends the write, then
releases. A one-second window only bounds a check that is expected not to finish; no check is a
latency threshold. The reads tried:

| Read | Where the remote is awaited |
|---|---|
| whole | inside the read's queue slot and its transaction: today's shape |
| local, then outward | after one local segment (permission check and local reads) has ended |
| local, outward, local | segment 1 checks, reads `x` and takes the revision; the remote is asked about `x` outside the queue; segment 2 compares the revision and reads `y`. A moved revision reruns both local parts, reusing cached remote answers, at most three times. Then all local parts run in one queue slot from the cache alone, or the read answers a retryable `409` |

A writer always sets `x` and `y` together in one operation, so a consistent answer has `x = y`
and a remote answer about that same `x`.

## Results

All twelve checks passed.

| Check | Result |
|---|---|
| A whole read with its remote held, then a write | The write did not finish while the remote was held |
| A segmented read with its remote held, then a write | The write committed while the remote was held. The read answered the scope as it was before the write, consistent |
| Five segmented reads held; then ten slow increments (read, await, write) and twenty pair writes, half throwing after their first row, all at once | All writes finished while the five reads were still held. The counter is 10, the pair 10 and 10. Every read's answer was consistent |
| What moves `total_changes()` | A read: no. A SQL write: yes. A key-value `put`: yes. A write rolled back: yes |
| Local, outward, local, with a write during the wait | The moved revision was seen, the local parts reran, and the second attempt answered consistently. The remote was asked twice, as its key had changed |
| The same, with no revision comparison (the negative control) | A torn answer: `x = 1`, `y = 2` |
| A write in every wait, moving the remote's key each time | After three reruns, a `409`. The remote was asked four times |
| A writer sending one write a millisecond while a rerun reads from the cache | One write got in. The first rerun answered, consistently |
| The same writer, with 5 ms of work between the two segments | Every rerun saw a moved revision. The one-slot fallback answered from the cache, consistently, with the remote asked once |
| A permission revoked while the remote is held | Local, then outward: `200`, with the data from before the revoke. Local, outward, local: `403` |
| A read cycle: scope A's read asks B, whose read asks A | Whole reads did not answer: a deadlock that waits out the call timeout. Segmented reads answered |
| Four reads whose remote takes 300 ms, with twenty writes sent beside them (an illustration, one run) | Whole: the writes done after 1263 ms, everything after 1263 ms. Segmented: the writes after 55 ms, everything after 305 ms |

## What it means

**The guarantee a segmented read keeps is linearizability at one point.** A local, then outward
read is ordered at its local segment. A local, outward, local read is ordered at its second
segment, which is accepted only if nothing committed since the first. Every operation that writes
is one segment and sees no other operation's half-done state, so K-6's contract test
(`serializes operations strictly per scope`) holds as written. What a reader can now observe that
it could not before is a write acknowledged while its own read is still in flight. That is a legal
order for two calls that overlapped.

**A revoke does not cut off a read already past its check.** A local, then outward read answers
`200` after a revoke committed during its wait, from data as it stood before the revoke. Today the
revoke would have waited behind that read and the answer would have been the same, so nothing is
leaked that was not leaked before. But the revoke now returns first. A read that must not answer
after a revoke is acknowledged needs a second local segment that checks again, which is the local,
outward, local shape. The record should say which shape the kernel uses by default.

**The revision.** `total_changes()` is allowed in a Durable Object's SQL, and the key-value API
counts too, since it is stored in the same SQLite database. A rolled-back write still moves it,
which reruns a read it need not have: the safe direction. The kernel's own bookkeeping writes count
the same way, so they cause reruns and never hide a change. It counts per connection. It starts
again when the object restarts, but a read waiting across a restart is lost with the object anyway.
The SQLite adapter keeps one writer connection per scope file, so the same function would serve
there; that half was not run.

**The rerun cap is cheap, and the `409` is the one path a caller sees.** Once a remote answer is
cached, a rerun's two segments run with no I/O between them. In workerd a call into the object is
delivered only while a segment waits for its turn, so only a write already queued can land between
them. A busy writer got one write in, and the first rerun answered. Reaching the one-slot fallback
took deliberate work between the segments. A caller sees the `409` only when writes keep changing
what the read asks the remote about.

**The cycle is real.** Two scopes whose reads ask each other deadlock today, in workerd, which is
the RFC's reason for segments. With segments they answer.

## What it did not show

- **How module code says it.** The spike calls segments by hand. An `OperationContext` verb that
  waits is what K-62 declined, so the shape an operation declares, and how the kernel splits it,
  is the record's to decide.
- **The edge.** One machine, local workerd only. An object reset or a code update during a wait was
  not run.
- **The SQLite adapter.** Its queue is the same promise chain (`adapter-sqlite/src/actor.ts`), but
  nothing ran on it.
- **What spans an operation today and would span segments.** `ctx.now()` is stable for a whole
  invocation (two segments would read the clock twice), the count of permission checks that fails
  an unchecked operation (#2387), and the invocation's log line and trace.
- **Writes.** A write that waits becomes a process (target §6, the next row). Nothing here splits a
  write.
