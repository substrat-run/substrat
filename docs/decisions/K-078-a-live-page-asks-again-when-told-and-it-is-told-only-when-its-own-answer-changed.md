---
id: K-78
date: 2026-12-10
layer: kernel
title: "A live page asks again when told, and it is told only when its own answer changed"
status: accepted
aliases: []
amends: []
tracking: ["#4361"]
---

# K-78 — A live page asks again when told, and it is told only when its own answer changed

> **Proposed 2026-12-10, ratified 2026-12-11.** Argued in [rfc/live-client.md](../rfc/live-client.md), on the
> evidence of [spikes/live-rerun](../../spikes/live-rerun/README.md).
>
> **Ratified 2026-12-11 by the owner.**

**All data reaches a page over HTTP.** A socket carries only which of the page's reads to ask for again. No
answer, no row, no name of a record and no write travels on it. A page without a socket polls, and is correct.

**What a page watches is a declared read and its input**, never an entity or an event. After a commit the
scope runs the read again as that person, through the operation's own parse, checks and output schema, in a
transaction that is always rolled back.

**A signal tells a person nothing that asking again would not.** It is sent only if the answer differs from
the one the page holds, and only the page says which that is. A change the person cannot see sends nothing, not
even that something changed. A refusal is an answer, so access that is withdrawn or given is signalled. The one exception is a session ended
elsewhere: until its socket ends, at most five minutes after the handshake, it can learn that a read changed.

**Every commit makes every watched read suspect.** Knowledge of which tables a read used may only skip runs,
and anything unknown is run. The page asks on an interval for each read that no open socket has confirmed as fully
live. One that depends on time or on something outside the scope never is, and since that can change with the data,
every run settles it again and the page is told. No read is silently stale. The comparison
is of data: a random cursor or the passing of time is not a change.

**When a page asks, the read is run.** The token it holds is a hash of the answer and nothing else. The scope's write
revision says whether a commit was missed, to the object that counted it, and never whether an answer still holds.

**A page asks for many reads in one request**, by the names of declared reads the app already serves. They are
answered from one moment, each under its own permission, and one that is refused does not fail the others. It is
not a query language. Both hosts have it.

**No signal is needed for correctness.** One may be lost. The page compares answers, not positions in a stream,
so what it missed is found the next time it asks.

`GET /api/live` (#938) and its entity names stay as they are for Ticket0's website widget, and gain no new use.

## Why

**An entity's name is the wrong signal.** It needs a permission path from every record to every reader, and an
event for every change. It misses the person whose access was just withdrawn, whose page most needs to change.

**A signal by table name is correct and says too much.** It tells every reader when others work, and turns every
write into one request from every open page.

**Data on the socket would be a second door.** A session, a suspended tenant, limits, scrubbing, logs and an app's own
route are judged on the way in over HTTP. Two reviews of a design that pushed answers found most of its faults in
judging them again. Pushing saves one request per change, and reading many in one request already saves the rest.
It can be added later, by a record of its own.

**Table knowledge as a filter, not as the source of truth, makes a mistake cheap.** A wrong declaration or derivation
leaves a page stale with nothing red. Here what the filter does not know is an extra run, and what it gets wrong the
poll finds, and is counted.
