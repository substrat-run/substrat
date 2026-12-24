---
status: building
layer: kernel
description: "How every Substrat app gets pages that stay current without hand-written API calls or polling code. A page names the declared reads it shows. All data travels over HTTP, many reads in one request from one moment; a socket only says which reads to ask for again, and only when that person's own answer changed. Covers the typed client for every app, the batched read, the signal, a core library without dependencies with TanStack Query as its first adapter and TanStack DB as a later one, what a read depends on, permissions, load with measured numbers, deploys, both hosts and the PR plan. K-78 and D-95 record it, ratified 2026-12-11. #4361."
---

# RFC: live pages and the typed client

**Status:** building. [target-architecture.md](../target-architecture.md) says which parts exist. · **Tracking:** [#4361](https://github.com/substrat-run/substrat/issues/4361)
· **Records, ratified 2026-12-11:** [K-78](../decisions/K-078-a-live-page-asks-again-when-told-and-it-is-told-only-when-its-own-answer-changed.md),
[D-95](../decisions/D-095-the-browser-client-is-generated-for-every-app-and-is-part-of-the-surface-a-release-is-held-to.md)
· **Evidence:** [spikes/live-rerun](../../spikes/live-rerun/README.md),
[spikes/live-client-adapters](../../spikes/live-client-adapters/README.md)

## Questions for the owner

> **Answered by the owner on 2026-12-11: yes to all five, as recommended.** K-78 and D-95 are ratified.

1. **Do we go on to the socket, or stop at polling?** PRs 1 to 5 poll and are complete without it.
   *Recommended: go on.* A page that polls every 10 seconds keeps its scope awake, about $1 a month for
   each scope used in office hours. With a socket it is 4 to 20 cents, and colleagues see each other's
   changes in under a second. *If no:* stop after PR 5. Nothing is thrown away.
2. **Is the typed client part of what a release is compared against?** *Recommended: yes*, for an app that
   declares one (D-95). A push with a stale client is then refused, as one with a stale `openapi.json`
   is. *If no:* the check lives in each app's CI, and an app without CI ships a client that is wrong.
3. **Are hand-written API calls in an app's pages refused?** *Recommended: refused in scaffolded and
   studio apps, a warning elsewhere for now.* A single call can opt out with a written reason.
   *Refused everywhere* would stop pushes of apps that exist today.
4. **A new public package, `@substrat-run/app-client`, Apache-2.0.** *Recommended: yes.* It ships inside
   customers' browser bundles, so it has to be permissive. Its first publish to npm needs you to set it
   up. *If no:* the library is copied into each app, and a fix reaches nobody.
5. **TanStack Query as the default in the scaffold and the studio, TanStack DB as a later choice?**
   *Recommended: yes.* Query is stable and 9.6 kB. DB is a release candidate, 75 kB, and treats what it
   holds as the whole set, which our paged lists are not (§6). No app imports either by name, so the
   default can change later.

## The short version

A page says which declared reads it shows. That is all an app author writes.

- **All data travels over HTTP.** A page sends the reads it needs in one request. The scope answers them
  from one moment and leaves out each answer the page already has.
- **A socket says only "ask again for these".** It carries no data. Without it the page polls, and
  everything still works.
- **A person is told only when their own answer changed.** After a commit the scope runs the read again
  as that person and compares. So a signal tells nobody that others are at work.
- **The client is generated**, so no path, parameter or type is written by hand.
- **The library has a core without dependencies**, and an adapter that the app picks in one line.

```ts
import { api, reads } from './api.generated.js';           // generated, imports nothing
import { live, act } from '@substrat-run/app-client/lit';  // one small library

items = live(this, () => reads.listItems({ listId: this.listId }));

// in the template: this.items.data, this.items.status, this.items.more()

await act(() => api.addItem({ listId, text }), {
  show: [[reads.listItems({ listId }), (page) => withDraft(page, text)]],
});
```

Adding an item shows it at once. The server's answer replaces it, or takes it away. Another person's
page shows it without a reload.

## 1. What is there today, and what #4361 assumed

`GET /api/live` exists (#938). The scope object holds a hibernating socket. After a commit it walks the
new events, checks per subscriber whether the event's entity may be read, and sends the entity's name.
Only Ticket0 uses it. Todo polls.

Five things the issue says do not hold when read against the code:

| The issue says | What the code does |
|---|---|
| Which screens a change concerns follows from entities and their read permissions | Not in Todo. An item is never linked to its list, so no permission path leads from the item to a reader. A derived target would reach nobody. |
| What a read depends on follows from `paged.over` and `emits` | Events are facts for other apps, not a log of changed rows. Deleting a list removes its items, shares and invites and emits one event. A pending invite that turns into a share removes a row and says so nowhere. |
| A missing event id shows a gap | Frames are filtered per person, so gaps are normal. The contract says the id is not a gap detector. Writes that emit nothing have no id. |
| Sending the answer costs the scope more than sending a hint | No. It costs less (§8). There are other reasons to keep data off the socket (§2). |
| Generated clients are redeployed on their own schedule | Mostly not. An app's page ships in the same release as its worker. The mismatch that does occur is an open tab that is older than the server (§9). |

Two more limits of today's channel matter here. It drops everything past 200 events in one commit. And
the frame about a withdrawn permission is withheld from the one person whose page must change.

## 2. HTTP for data, a socket for signals

**Every read and every write is an HTTP request.** The router limits it, the log records it, the trace
follows it, the idempotency key protects it. None of that exists on a socket.

**A socket carries only which reads to ask for again.** An earlier draft sent the answers over it. That
saves one request and one round trip per change. It also has to solve again, on a second path, what HTTP
already solves: a session that has ended, a suspended tenant, scrubbing, an app's own route in front of a
read, limits, logs. Two independent reviews found most of their faults there. The batched read (§3) took
away the main reason for it: a page with six stale reads now sends one request, not six.

**So the question of pushed answers is closed for now, not for good.** A signal can later carry the
answer, to a client that says it accepts one. That would need its own record, and numbers from TEST that
show the saved request matters. Nothing built here stands in its way.

**Calls over the socket are rejected.** A write that arrives on a socket would need a second copy of
limits, idempotency, tracing and the request log. It would save tens of milliseconds at most.

**Live is on by default for signed-in screens.** Polling is the floor under it, taken without the app
asking. An app can turn it off for one read or for all of them. A tab has one socket per scope, shared by
every read it shows.

Where a socket is the worse choice:

| Case | What happens instead |
|---|---|
| A public page with many visitors | No socket. Ordinary requests, which can be cached. |
| A page that rarely changes, or a read nobody waits for | `live: false` on that read. It is read again on focus and after the person's own writes. |
| A network that blocks upgrades | The page notices after one try and polls. It tries again when the tab comes back. |
| A staff member impersonating | No socket. The session is then checked on every request, as it has to be. |

**Server-sent events** do the same job one way, over plain HTTP, and pass some networks that block
upgrades. But a Durable Object can sleep with a hibernating WebSocket open, and it cannot while a request
is still being answered. An open event stream is such a request, so one open tab would keep the scope
awake and billed all day. (This follows from Cloudflare's description of the object's life. I have not
measured it.) Sleep is the whole saving, so it is a WebSocket.

## 3. Many reads in one request

```jsonc
// POST /api/reads
{ "v": 1, "reads": [
  { "id": "a", "operation": "todo/list-items", "input": { "listId": "…" }, "pages": 2, "have": "k3…" },
  { "id": "b", "operation": "todo/list-shares", "input": { "listId": "…" } } ] }

// 200
{ "v": 1, "answers": [
  { "id": "a", "result": { … }, "more": true, "token": "p9…" },
  { "id": "b", "problem": { "status": 403, … } } ] }
```

It runs declared reads by name. It is not a query language, and it offers nothing the routes do not.

| Question | Answer |
|---|---|
| One moment? | Yes. All reads run in one transaction, always rolled back. They agree with each other. |
| Which reads? | Those the app serves as `GET`. The mount holds that list. |
| Permissions | Each read goes through the host's ordinary door: parse, entitlement, guards, its own checks, output schema. |
| One is refused | It answers its own problem document. The others are unaffected, and the request is still `200`. Each runs in its own sub-transaction. |
| Unchanged answers | `have` is the token of the answer the page holds. The same answer comes back as `"same": true`. |
| Caching | `no-store`. The token does what an `ETag` does, per read. Single `GET` routes keep their `ETag`. |
| Limits | 32 reads, 50,000 rows looked at, about 1 MB. What does not fit beside the others answers `"later": true`, and the client asks for it again. A read that needs more than the whole limit by itself would get that answer for ever, so it answers `"alone": true`, and the client uses its own route, which goes on from a cursor. Rows are counted, not time (§8). |
| Who decides what goes together? | The library. It collects everything asked for in the same tick, and everything one signal made stale. A slow read can be marked to travel alone. |
| A read that waits on something outside the scope (K-76) | Not in a batch, since it would hold the others. The client calls its own route. |
| A read whose answer carries headers the client needs, such as the entity tag that protects the next write | Not in a batch. The generated file says which, and the client calls the method it always had. |
| Two scopes on one page | One request per scope. They share no moment, and cannot. |
| The log | The request's own line names each read and how it ended, as it does with store calls, so a page of 30 reads costs one line and not 31. The number of rows a read looked at stays in the scope, since it says something of the rows a person may not see. Denials go to the denial log as today. |
| Limits per person | The router counts one request, since it does not read the body. The scope charges each read to the person's allowance (§8), or a batch would be a way around the limit. |
| OpenAPI | Not in it. The path serves the app's own pages and is versioned with the library. The single routes are the documented API, and they answer everything it does. |

**An app's own route or middleware in front of a declared `GET` must hold here too.** The mount cannot
run it, so it leaves that read off the list and says so at start. The client then calls the route itself,
as it does for a read with a hand-written `respond`. App code is the same in both cases. The platform's
own middleware, such as the request log, does not count.

**The token is a hash of the answer and nothing else**, so an ask always runs the read. An earlier version put the
scope's write revision in it too, to answer `same` without running anything while nothing was written. That number
is not a fact about the answer. Time passes without a commit, so an overdue list or a grant that ran out would have
stayed on the page. New code answers differently at the same revision. After a rewind, or in another store, the same
number stands for other data. What it saved was a fraction of a millisecond in a scope the request had already woken.
The page could have made the hash itself, so it says nothing new and needs no seal.

**The same data has to give the same token.** Today it would not. A list that hides rows hands out a
sealed cursor with a random part, so two runs over unchanged data differ. A batched read has no cursors.
A page that wants more asks for one page more (`pages: 3`), the scope walks from the start, and the answer
says only whether there may be another. No row is then shown twice or skipped when rows move, and no cursor
expires under a page that has been open for an hour.

Such a list also stops after a random number of rows today, so that a person cannot measure what is
hidden. These runs do not use that stop. They go on until the pages are full or the data ends. At the row
limit the answer is `later` or `alone`, never "no more". The read's own route keeps the stop and its cursor, so a
list where a person sees a few of very many rows works there as it does today. The limit is drawn anew for each
request, between half of it and all of it. Were it fixed, a person could add reads of a known size until the answer
turned to `later`, and so count rows they may not see.

## 4. The signal

The socket is on the same path, `GET /api/reads` with an upgrade.

```jsonc
// page → scope
{ "v": 1, "watch": [{ "id": "a", "operation": "todo/list-items", "input": { … }, "pages": 2, "have": "p9…" }],
  "unwatch": ["b"] }
{ "v": 1, "have": [{ "id": "a", "token": "q1…" }] }
// scope → page
{ "v": 1, "watching": [{ "id": "a", "live": "full" }] }
{ "v": 1, "stale": ["a"] }
```

**The rule, stated so it can be tested:** *the socket tells a person nothing that asking again, or watching anew,
would not.* If asking again would give the answer the page already holds, no signal is sent. A refusal is an answer,
so access that is withdrawn or given is a change like any other. It gets a token of its own for this, made in the
scope from its code and text, and that comes with the socket.

A cheaper signal would name the tables that were written. It would tell every reader when others work, and
turn each write into one request from every open page. Others have measured how much that matters: in
Lovable's realtime service 88 % of the evaluations after a write find nothing new (§7).

### What happens after a commit

1. Every write goes through the scope object's one SQL handle, which counts a durable revision in the same
   transaction. That includes writes no operation made: a changed role, a grant the control plane projects,
   an erasure. The handle also notes in memory which tables were written. The platform telling the scope
   that it is suspended counts no revision today, so that delivery queues a pass itself.
2. The writer gets its answer. Today's channel makes the writer wait for the fan-out. This does not.
3. A pass is queued behind waiting writes. It reads the scope's own lifecycle first, and a suspended scope
   closes its sockets. A watched read is clean if the notes show that none of its tables were written since it was
   checked. The others are run as the person and rolled back. A read that is never run on a commit (§5) is left alone.
4. An answer that is not the one the page holds sends `stale`. A mark (§5) that is not the one kept with the socket
   replaces it and sends `watching`, also when the answer is the same.
5. The page sends one `POST` for everything the signal named, and then `have` with the tokens it now holds.

**The scope compares with the answer the page holds, and only the page says which that is.** The page asks at other
times too: after its own write, on focus, on the interval. If the scope compared with the answer it last ran itself, a
change that was made and undone between two passes could leave a page on the answer in between, and nobody would tell it.
So the page sends `have` for every answer with a new token, whatever made it ask.

**`have` seldom costs a run.** The scope has just given that answer itself, and remembers it for a while: whose it was,
the token, the revision, the clock and the mark. The watch takes all of them over, and another mark than before sends
`watching`, as after a run. If none of the read's tables were written since, nothing is left to do, and otherwise the
next pass runs it. A token the scope does not remember leaves the watch checked at no revision at all, so it is run,
also if the object sleeps first.

**Nothing rests on memory.** The socket's attachment survives sleep, and it holds, per watch: the read and its input,
the token the page holds, the mark, the revision it was checked at and, for a read that uses the time, the clock of the
answer. Beside them it has the version of the code. After a sleep, which comes after ten quiet seconds and so is the
ordinary case, the notes are gone. Then the revision decides whether there is anything to do: unmoved means no commit
was missed, and moved makes every watch suspect that its mark lets a commit run. The revision kept is the one the run
saw, and it is written down after the signal is sent. So a pass that fails or is cut off is done again, and a page may
be told twice but not left out.

**The revision never leaves the scope**, and it is compared only with itself: in one store, on one history, under one
version of the code. Other code makes every watch suspect, its mark included. A rewind turns the number back, so the
scope first closes every socket and then rewinds, and a pass looks at open sockets only. A scope that moves closes its
sockets and goes on as another object, which has none. The page then comes back with its tokens, and its reads are run.

**After a person's own write** the page does not wait for a signal. It asks again at once. A read started
after the write answered includes the write, and the consumers in the same scope that ran before that
answer. What the write sets off elsewhere, in another app or a job, arrives later as its own change. If
the pass after the write is quicker than the page's `have`, the writer is signalled too, asks, and hears `same`. That is
one spare request at most per write.

**After a reconnect** the page sends its watches with the tokens it has, and each read is run once, with the clock as it
is now, as if the page had asked. Then comes `watching`, and `stale` for those that differ. Nothing can have been missed,
because answers are compared, not positions in a stream.

**Delivery may fail, on purpose.** A lost signal, a busy scope or a dead socket costs time and never correctness. How
much time: a read the socket has confirmed is not polled, so what it lost is found when the socket is replaced, after
five minutes at most, or when the person looks at the tab again. Everything else is found by the next poll.

## 5. What a read depends on

**The base rule is that every commit makes every read suspect.** On its own that is correct for everything
in the scope's database, and it needs no analysis. Everything below only saves work.

**Recorded while the read runs, not declared or derived.** The read's SQL goes through one handle. The
table names in its text are collected there, the kernel's own tables included, so the grants and roles a
check looked at are part of the record. The spike found no read among 2,362 that opened a table its text
did not name. A write is matched by its named tables, closed over the schema's triggers and foreign keys;
86 of 1,035 writes need that. A text the scanner cannot read, or a view, counts as "everything".

A declaration would be a second description of the handler, and it goes stale in silence. A derivation from
the model covers the reads the kernel composes and none of the others.

| Kind of read | What happens | `live` |
|---|---|---|
| A list, a join, engine data, a count, a search | All of it is tables in the scope. Recorded. | `full` |
| A read that narrows row by row | Its checks read the grant tables. Recorded, and run again for that person. | `full` |
| A read that uses the time (`ctx.now()`), or a grant that expires | Nothing commits when time passes. On a commit it runs with the clock held where it stood at the answer the page holds, so a difference is a difference in data. The scope knows that clock because it gave the answer. The page cannot name one, or it could ask as it was before a grant ran out. Where the scope no longer knows, it runs with the clock as it is now. The interval covers the rest: that ask runs the read with the real clock. | `partly` |
| A read that uses something outside the scope (a person's profile, entitlements read from the directory, a wait on another app), or SQLite's own clock | Never run on a commit, so a hundred pages never become a hundred outward calls per write. Polled. A run in a pass that turns out to need something outside is stopped there, before the call, and gets this mark. | `partly` |
| A read whose two runs over the same data differ | Found by running it twice the first time it changes, and again if it changes in several passes in a row. Polled. | `poll` |
| A read that writes, that costs more than a turn (§8), that answers `alone` (§3), or that fails with something other than a refusal | Never run on a commit. Polled. | `poll` |

The mark is set where the value is read, not per member of `OperationContext`. The same `ctx.check` reads the
scope's own tables in one deployment and asks the directory in another, and only the second is `partly`.

**Every run sets the mark again**, because it can change with the data: a grant without an end is replaced by one that
runs out tomorrow. The answer is the same, and from now on time alone can change it. The run may be a pass's, or the
one behind an answer that `have` names. Either way the page is told whenever the mark kept with the socket changes.
This misses nothing for a `full` read: what it does follows from its tables alone, so its mark can change only with a
commit that makes it run. A read that is no longer run on commits can get a better mark from a later `have`, or with
the next socket.

**The floor.** A visible page asks for every read it shows every 60 seconds, and on focus. One thing takes a read off
the interval: the last word about it on the socket that is open now is `full`, and the page is not waiting for an
answer to it. So a page without a socket polls everything, whatever the reason it has none. That is every page until
PR 6, every page of a self-hosted app, one behind a network that blocks upgrades and one seen by a staff member
impersonating. The mark is the socket's to give, and an answer over HTTP does not carry it. The app can read the state
(`items.live`). No read is silently stale.

**A `full` read is checked too.** Just before a socket's time is up (§6), the scope runs its reads whatever
the notes say. If one changed while the notes called it clean, the notes were wrong, and the scope logs a
defect. And before we rely on signals at all they run in the shadow of the poll (§7).

### The whole loop in two tables

**Each value has one owner, and the other side is told every time it changes.** The token is the page's, and `have`
tells the scope. The mark is the scope's, and `watching` tells the page. Nothing else is kept on both sides.

What each side holds for one read, and the only things that change it:

| Holder | What | Changed by |
|---|---|---|
| Page | The token of the answer it shows | An answer. Of two on their way, the one asked for last counts. |
| Page | The mark | `watching` on the open socket. Forgotten when the socket closes or the watch changes, for example to one page more. |
| Page | Whether an answer is owed | Owed from a `stale`, the person's own write or an ask that failed. Settled by an answer asked for after that. |
| Scope, kept with the socket | The token the page holds | `watch` and `have` from the page, nothing else |
| Scope, kept with the socket | The mark, the revision checked at, the clock of the answer | A run, or `have`: from the answer it names if the scope remembers it, and otherwise "checked at none" |
| Scope, in memory | Which tables were written and when, which tables each read used, the answers just given | Gone after a sleep, and then every moved revision means "run it" |

And each thing that can happen:

| Event | The page | The scope |
|---|---|---|
| A commit | Nothing, until told | Runs the suspect reads. Not the page's token: `stale`. Another mark: `watching`. |
| `stale` arrives | Owes itself an answer and asks. One already on its way does not settle it. | Keeps the old token until the page names a new one |
| An answer with a new token, whatever made the page ask | Shows it, sends `have` | Takes the token, and the mark if it remembers the answer: `watching` if that is another one. Settled if no table of the read was written since the answer. Otherwise, or if it does not remember, the next pass runs it. |
| The answer `same` | Settled. Sends nothing. | Nothing |
| The person's own write | Asks at once, and then the row above. A new item with a due date makes the list `partly` here, before any pass. | A commit like any other |
| A change made and undone between two passes | If it asked in between it shows the middle answer, and has said so | `have` names an answer older than the last commit, so the read is run, differs, `stale` |
| Focus, or the interval | Asks for everything, or for what is on the interval | As for any answer |
| A grant is replaced and the answer stays the same | Goes to the interval if the mark is no longer `full` | The grant tables were written: a run, the new mark, `watching` |
| A grant runs out, a date passes | Finds out on the interval. The read was never `full`. | Nothing. No commit. |
| A commit makes a read need something outside | Goes to the interval | Stops the run before the call: the new mark, `watching`, not run on later commits |
| An ask fails, or is refused before it reaches the scope | Still owed, so on the interval until one is answered | Knows nothing of it |
| The socket closes, and a new one opens | Forgets the marks and polls everything. Sends its watches with the tokens it has. | Runs each once with the clock as it is, then `watching`, and `stale` for those that differ |
| The object sleeps and wakes | Nothing | Has what is kept with the socket. Moved revision: every watch a commit may run is suspect. |
| New code | Nothing, until the next commit or the next socket, five minutes at most | Every watch is suspect, also those a commit did not run before |
| Suspended, rewound or moved | Its socket closes, and it polls | Closes its sockets first |

So a visible page is behind for more than about a minute only if a signal was lost, new code came or the notes were
wrong, and then for five at most. A read the app has set to `live: false` is outside all of this.

The tables were run as a small model, with the events in four million random orders: no page was left behind. With
any of six faults put back, the three a reviewer found among them, it finds one. PR 6 carries such a test against the
real code, since a fault here sits in an order nobody thought of.

## 6. The library, and TanStack

`@substrat-run/app-client`, Apache-2.0, has one entry point per part, and each adapter's package is an
optional peer dependency. What an app does not use, it does not install or load.

| Entry | Holds | Needs | Size, spike |
|---|---|---|---|
| `.` | The core: one socket per scope, reconnect, batching, the poll floor, quiet hidden tabs, which reads are stale | nothing | 0.5 kB in the spike; 2 to 3 kB is my estimate with reconnect and polling |
| `/query` | Cache, shared reads, optimistic writes | `@tanstack/query-core` | 9.6 kB with it |
| `/lit`, `/react` | `live` and `act` for that framework | the framework | small |
| `/db`, later | The same reads as collections | `@tanstack/db` | 75 kB with it |

**The core keeps no data.** It has no cache, no retry rule and no merging of results, because those are what
an adapter is for. Per read it offers `key`, `read(have)`, which answers a result with its token or `same`, and `onStale(fn)`.
That is the whole surface an adapter is written against. The core sends `have` itself, since it sees every token on
its way through.

**Two adapters were built against that surface before it is frozen.** Both ran on the same core, with no
change to it: two reads in one request, another person's change, an optimistic row confirmed without a
frame that shows it twice or not at all, a refused write that leaves nothing, access withdrawn and given
back. Query ships. DB stays a spike, whose job was to show that the surface is not shaped by Query.

**The app imports only our names.** `live`, `act` and the type `LiveState<T>` are ours. One line in the
app's start picks the adapter. A lint can hold it: a page that imports `@tanstack/*` is off that path, which
is allowed and then the app's own choice.

**The generated file still imports nothing.** A descriptor, `reads.listItems(input)`, is a plain object with
the operation, its input and the name of the client's own method for the same read, which is what the library calls
when a read cannot be in a batch. A constant, `facts`, holds what an adapter needs beyond that, and comes with the
first adapter that needs it. A bundler drops it when nobody reads it.

**Versions.** The exchange has its own number, `v` (§9). The library follows ordinary semver and says which
`v` it speaks. The file and the library meet only in the shape of the descriptor, which grows by addition.

### Is Query needed by default?

Not for lists. `<sub-entity-table>` keeps its own rows and has `reload()`, so `onStale` calling `reload()` is
all it takes, on the core alone. An app of tables and forms can stop there.

It is needed where a screen shows reads of its own, where two parts of a page share a read, and for
optimistic writes. The studio writes such screens all day, and a cache written per app is exactly what #4361
is about. So the scaffold and the studio get Query, and it is loaded by a page that uses `live`.

We use `query-core` with our own small controller for Lit. TanStack's Lit package is at 0.2 and the part we
need is a page of code.

**Optimistic writes are a layer, not an edit.** The last answer is kept untouched, and each pending write
adds a function on top. It is dropped in the same step as the first answer that was asked for after the write
was saved, or when the write fails. Two writes in flight never undo each other, which a saved copy to roll
back to would. Query's own pattern edits the cache and restores it, so the adapter does this part itself. A
write carries an idempotency key, so one whose reply was lost can be sent again. An operation may opt out of
keys; the generated client says which do, and for those a lost reply is shown as unknown and not retried.

### Why TanStack DB is not the default

**(a) What the client would have to emit**, for a collection nobody writes by hand. `facts` carries it:

- per entity: its name and key;
- per read: the entity its rows are, whether it is paged, which inputs filter which columns, and whether it
  can be a whole set;
- per write: the entity, whether it answers the saved row (41 of 83 writes in four demos do), and whether it
  takes an idempotency key;
- and where the kernel composes the write (create, archive, trash and their opposites), that kind.

A write needs no event id back. The page reads again after the write, and that read includes it. Event ids
would not do: some writes emit nothing.

One thing cannot be emitted. The model does not say how a hand-written operation changes a row, so an
optimistic version of it needs one function from the app, with any library.

**(b) Only where the set is complete.** DB takes a read's answer as everything there is, and removes local
rows that are not in it. Handed page one of a list, it would delete the rest. The model can prove which reads
*could* be whole sets: a list the kernel composes, whose permission does not narrow. That is 12 of 71 reads in
the four demos counted. Whether one *is* whole is known only from an answer that says there are no more pages. Its on-demand mode loads
by filter and order instead, but every answer must be complete for what was asked, so it needs filters and
sorting on the server that a declared list has only where the app declared them.

**(c) App code stays free of its types** in the same way as with Query.

**(d) It becomes the default when** these hold: 1.0 has been stable for some months; there is an adapter for
Lit, or ours is as small as the one for Query; it adds about 30 kB or less; and most lists in real apps are
whole sets, or customers ask for boards and offline work, where it is the better tool. It also needs a place for
"you no longer have access", which a collection does not have; the spike kept that beside it.

## 7. What Lovable's realtime service tells us

[Lovable's account](https://lovable.dev/blog/lovable-realtime-service) came out while this was written. They
replaced polling for a product with millions of open subscriptions. They reached much the same shape: the
client names a query and its parameters, the server runs it again when something it depends on changed, a hash
decides whether to say anything, a reconnect starts by comparing hashes, and a tab has one socket. They
also chose weak delivery promises, with correctness in the comparison and not in the messages.

**Borrowed:**

- **A shadow phase.** Signals run while pages still poll. Every change a poll finds that no signal
  announced is counted, for each read. Signals replace polls only when that count is zero for long enough. It
  measures the one thing that matters, in production, before anyone depends on it. The scope does the count,
  since it knows when the row was written.
- **The measure is the time from commit to signal**, at the 50th, 95th and 99th percentile.
- **Reconnects are spread over 20 seconds**, and the rollout goes by share of tenants.
- **One command runs all of it on a developer's machine** (`substrat serve`, §10).

**Not borrowed:**

- **A separate service with a message bus.** Their database is far from their sockets, so they had to build the
  road between them. Our read, its permissions, the commit and the socket are in one object.
- **Pushed answers and differences.** They pay for a run far away and want to use it. With our sizes the request
  is cheap, and §2 says what it buys.

They turned down "tell, then let the client pull" since tracking what changed, withdrawn access included, is
the hard part and remains. That is true. Our scope object already has that tracking, as one SQL handle that
every write passes.

## 8. Load and cost

**The case: one list open in 200 tabs, ten writes a second.** From the spike, in local workerd. The ratios
matter, the milliseconds are not production's. Time is counted inside the scope, the same way in each row.

| To bring 200 pages up to date once | Scope time | Rows read | Requests |
|---|---|---|---|
| Signal each person whose answer changed, each page asks (chosen) | 200 runs + 200 reads ≈ **138 ms** | 232,000 | 200 |
| The same, with one run shared by everyone allowed | 2 runs + 400 checks ≈ **50 ms** | 13,000 | 200 |
| Send the answer over the socket | 200 runs ≈ **72 ms** | 116,000 | 0 |
| Signal by table name, each page asks | 200 reads ≈ **68 ms** | 116,000 | 200, and for every write, seen or not |

**The chosen one is the dearest of the four when everybody's answer changes.** That is the price of keeping
data off the socket and telling nobody about others' work, and it is why sharing (PR 7) is in the plan. When
the answer did not change, which is the common case, it sends nothing and costs half.

Done for every write, 138 ms would be 1.4 seconds of work every second. So:

- **Writes are coalesced.** One pass covers every commit before it. A pass starts at most every 250 ms.
- **Passes take at most a tenth of the scope**, and the reads they cause are counted in. In the first row that is
  one round every 1.4 s. The writers keep the rest.
- **A pass works in turns of about 20 ms**, counted in rows and statements. One read is never split, so one that
  costs more than a turn is not run on a commit. A writer then waits for one turn at most. The scope's queue has
  no priorities, so this bound is the writers' protection.
- **Runs a person asks for are charged to two allowances a minute**: every read in a batch, every new watch, and a
  `have` that needs a run. One counts the rows the answers **show** (#4580): 500,000, so a list that counts its
  `total` costs the page it shows and not the size of the list. The other counts the rows the scope **looked at**,
  as the host counts them and never from an answer's size: 4,000,000, about ten rounds of the 400,000 rows one person
  on a large list costs. A smaller page, an answer that is no list or an error shows less than a run looked at, so
  only this one bounds what such an ask costs the scope. Messages on a socket never pass the router, where requests
  are limited. Past either, a batch answers `429`, and a watch waits for the next pass.
- **Cost is counted, not timed.** In a deployed Worker the clock stands still during synchronous work, so code
  that times itself measures zero. It works locally, which is why it is written down here.
- **One run for many readers** applies where the kernel composes the read itself, the permission does not narrow,
  and no guard is declared. The answer then depends on the person only through the check. Any other handler may
  look at who is asking, so it runs per person. In the demos, 16 of 87 reads qualify. For the others, an answer
  a pass computed can be kept in memory for the request that follows, if TEST shows it is needed.

**Two bad cases remain.** `todo/my-lists` with 50 lists checks each one: 5.7 ms a run. With 200 tabs a round is
over two seconds of work, so a tenth of the scope allows one about every 23 seconds. The page is right and late,
and the writers are unaffected. And the filter knows tables, not rows: with 200 tabs on 200 *different* lists, an
item added to one makes all 200 suspect. The runs find no change and nothing is sent, but they are run.

**What it costs**, for one hour of that load at one round a second, from Cloudflare's published prices (an
estimate, not a bill): $1.16 unshared, $0.37 shared. Sending the answers would be $0.42. The `have`
messages add less than a cent, since twenty of them are billed as one request.

**The ordinary case matters more: a page that is open while little happens.** An object sleeps after ten seconds
without an event, and a sleeping one is not billed for time, its open sockets included. The keep-alive is
answered without waking it.

| One scope, used 8 hours a day, 22 days | Object awake | Estimate a month |
|---|---|---|
| Poll every 10 s, any number of tabs | all of it | about $1.00, and requests |
| Poll every 60 s, one tab | a sixth | about $0.17 |
| Socket, every read `full` | a thirtieth to a fifteenth | $0.04 to $0.07 |
| Socket, one read `partly` | about a fifth | about $0.20 |

The socket rows hold for one tab or thirty, because sockets end and intervals fall at shared moments. With each
tab on its own clock, thirty of them would keep the object awake all day. **A tenant at rest still costs storage
only (D-79).** A tab hidden for five minutes closes its socket and comes back on focus. The scope sets no timer
for any of this.

**Limits**, each ending in polling and never in an error on the page: one turn per read, 8 sockets per person (as
today), 32 watches per socket, 2 kB of input per watch, and 12 kB for a socket's whole list: what is kept with
a socket may be 16 kB, and the object keeps fields of its own there.

**Not measured:** anything deployed. Before signals are on by default I would like to run this load in TEST, and
will ask first.

## 9. Permissions, sessions and deploys

Since every answer is an ordinary request, a session, a suspension, a limit or a scrubbed field is judged where it
is judged today. What is left is the signal, and who may hear it.

| Event | What the open page sees |
|---|---|
| Access withdrawn | The grant tables changed, so the read runs and is refused. A signal. The page asks, gets the refusal and drops the data. The list it came from loses its row. Where grants are asked from the directory instead, within a minute. |
| Access given | The same, the other way. A watch on a refused read stays. |
| The session ends, or the person signs out here | The socket is closed, and the store emptied, in every tab of the app. |
| Signed out elsewhere | A socket lives at most five minutes. Until then the old session can learn that a read changed, never what it says. Its next request is refused. |
| The tenant is suspended | The scope closes its sockets. The page polls, and its next request is refused. |
| The person comes from another app (K-63) | The socket ends when that standing does, so the two bounds do not add up. |
| A person is erased | Erasure writes through the same handle, so pages that show their data are told. |
| A preview or a copy of the scope | Another object, with no sockets. Nothing is carried over. |

The origin check stays as it is: a page on another site cannot open a socket with the person's cookie. Where a
person picks one of several sites in the app, the choice travels in the socket's address and is resolved at the
handshake, because a browser cannot set a header there. `ctx.log` in a run nobody asked for is counted, not
written, and a pass writes one log line of its own.

**Deploys.** An app's page and worker ship together. What can differ is an open tab and a newer server, or after a
rollback an older one.

- **A sleeping socket survives a deploy**, and the object wakes on the new code. Attachments carry the version that
  wrote them, and another version makes every watch suspect.
- **A rollback to code from before the socket** leaves one that answers its keep-alive and is dead. Such code never
  answers `watching`, so a page that reconnects gives up and polls everything. Until then, five minutes at most, the
  reads the socket had confirmed are asked for only on focus and after the person's own writes.
- **The exchange has its own number, `v`.** Within a number only additions are allowed. A server speaks its own and
  the one before. An older tab is told to reload, and keeps showing what it has. It never reloads on its own: a
  person may be writing.
- **A field added** is ignored by the old page. K-65 already forbids removing or retyping one inside a major. **An
  operation that is gone** answers the same 404 as its route, for that one read.
- **A worker without the route** answers 404. The library then uses the single routes and says which version is
  needed. The CLI refuses the pair at push.

**When a scope runs as a facet**, which no deployed scope does yet, the supervisor holds the sockets and the facet
runs the reads. Every answer from the facet then carries its write revision and an id for its start, and the
supervisor, which sees every call, decides whether a pass is due. A call that failed carries neither, and then a pass is
due: a missing revision means unknown, never unchanged. A scope that is fenced or has moved refuses every call, so its
sockets are closed and not retried. This is its own PR.

## 10. Where each part lives, and both hosts

| Part | Home | Why there |
|---|---|---|
| Run a set of declared reads in one rolled-back transaction | the scope-host contract in `kernel`, both adapters | It needs the operation table, the checks and the transaction. It knows no domain. |
| Which tables a read used; sockets; passes | `adapter-cloudflare`, the scope object | Only that object knows when a commit happened, and only it can hold a socket while asleep. |
| `POST /api/reads` and its upgrade | `vertical-host` | Sign-in, the routed scope and the origin check are already there. |
| Mounting it | the generated entry (`model-emit`) | An app author writes nothing. |
| `reads`, `api`, `facts` | the generated client (`model-emit`) | They are facts from the model. |
| Socket, batching, cache, `live`, `act` | `packages/app-client` | It is behaviour, so a fix must reach an app by a version bump and not by re-emitting it. |
| `substrat client [--check]`; `substrat serve` passing sockets | `cli` | Outside apps have no other tool. |

The kernel learns no entity, engines change nothing, and the vertical still owns every screen.

**The pure SQLite host** serves `POST /api/reads` and answers the upgrade with `501`, as today. A self-hosted page
polls every 60 seconds and after each own write, with the same library and the same app code. One suite in
`packages/contract-tests` holds both hosts to the same answers: one moment, refusals as answers, nothing written
survives, the same data gives the same token, pages, and what answers `later` or `alone`. Which commit makes which
read suspect is the hosted adapter's own suite.

`substrat serve` runs the hosted path in workerd, but its local router drops upgrades. It learns to pass them, and
the scaffold's Vite proxy gets `ws: true`. Then live pages work on a developer's machine.

## 11. The typed client for everyone

Today `pnpm lint:client` renders the client, for four demos and the dashboard, inside this repository only. The
scaffold and the studio's apps call a generic `/api/invoke` with strings.

- **Emitting.** `substrat client` renders it with the `model-emit` the project pins, as `substrat entry` does. The
  same model gives the same bytes.
- **Refusing drift.** `substrat client --check` locally, the same check in `substrat surface --check`, and in the
  platform's build (D-95).
- **Scaffold and studio.** `create-substrat` gets a small page on the typed client. `portal-starter`, which the
  studio copies, loses its untyped `invoke` and `pagedRead`. The studio re-emits the client after a turn, as it
  does the entry.
- **Refusing hand-written calls.** A `boundary-lint` rule over an app's page source refuses a `fetch` or
  `new WebSocket` to the app's own `/api`, outside the generated file. `/api/me` and file uploads get a place in the
  client, since those are the calls people write today. An exception is a comment with a reason.
- **An existing app moves in four steps, each useful alone:** declare `substrat.client`; replace calls the rule
  points at; re-emit the entry, which mounts the route; change a fetch to `live(…)` one screen at a time. An app whose
  operations declare no routes starts by declaring them; Shop, Meridian and Manyfold are there today.

## 12. The alternatives

| | What it is | Where it fails |
|---|---|---|
| **Entity hints** (today) | Say which record changed | Needs a permission path from every record to its readers, and an event for every change. Misses withdrawn access. The page must know which reads a record affects. |
| **"Something changed"**, or table names | One nudge per commit to everyone | Correct and simple. Tells every reader when others work, and turns each commit into one request per open page. |
| **Signal when the answer changed** (chosen) | Run the read as the person; tell them to ask again | Runs the read twice when it did change. |
| **Run and send** | The same run, and send the result | Cheaper per change. A second path for data, with everything §2 lists. Left open. |
| **Row changes and kept queries** | Work out from each changed row how each answer changes | Cheapest at large scale. Needs our own query language. Handlers here are code with permission checks in them. |
| **A synced local database** | Copy rows to the browser, query there | Excellent offline. Permissions must become row filters, withdrawn data is already on the device, and the operation stops being the only door. |
| **Polling alone** | PRs 1 to 5 and nothing more | The strongest alternative, below. |

**The case for stopping at polling** is good, and it is why the plan is cut there. It needs no passes, no attachments
and no facet split, and for the 200-tab hour it costs less. Two things speak for going on. The common case is the open
and quiet page, and there polling is the dear one, since it never lets the object sleep; that cost grows with every
customer. And ten seconds is visible to two people who look at the same list.

**Why this one lasts.** An app names a read and gets its current answer. It never learns how. What is underneath, the
trigger, the cache, even whether answers are pushed, can be replaced without a change to app code, the model or a
permission.

**What would change my mind:**

- TEST shows the extra request matters, in time or money. Then answers are pushed, as an addition (§2).
- Real apps have screens whose reads are heavy, per person, and watched by hundreds. Then the kernel needs to compose
  more reads, or keep query state for those it composes.
- A customer needs to work offline. That is a different product and would sit beside this one.
- The shadow phase counts misses. Then the table filter goes, and every commit runs every read until the cause is
  known.

## 13. What we deliberately do not build

- Offline work, a local database, or merging of edits. Presence, cursors, typing indicators: they are not reads.
- GraphQL or any free-form query. A batch names declared reads.
- Token-by-token assistant answers. Those have their own stream ([assistant.md](assistant.md)).
- Live reads across scopes or apps. A read that waits on another app is `partly` live.
- Live routes for anyone but a signed-in person: no capability links, no service accounts, no other apps.
- A way for an app to push a message of its own.
- Ticket0's website widget stays on `GET /api/live`. Its reader holds no permission, and the site it sits on is not
  ours. That route is kept as it is and gets no new features.

## 14. The plan

| PR | Contents | Useful alone because | Needs |
|---|---|---|---|
| 1 | `substrat client [--check]`; the check in `substrat surface` | An outside app gets a typed client | nothing |
| 2 | The client in the scaffold, `portal-starter` and the studio; the rule against hand-written calls | Apps built from today have no untyped calls | 1, question 3 |
| 3 | The client in the platform build's check | Nobody ships a stale client | question 2 |
| 4 | `POST /api/reads` on both hosts, its contract suite, mounted by the entry | One request and one moment per page | nothing |
| 5 | `@substrat-run/app-client`: the core on polling, the Query adapter, Lit and React; `reads` and `facts` in the client; Todo moved to it | Optimistic writes, right after every own write, no refresh code in an app | 4, questions 4 and 5 |
| 6 | Signals on the scope object: the filter, passes, budgets; `substrat serve` passes upgrades; the shadow phase. Todo with two browsers, Ada and Björn on one shared list, a withdrawn share and a grant changed by the control plane included | Others' changes appear by themselves | 5, question 1, K-78 |
| 7 | One run for many readers; the load of §8 run in TEST | Large teams cost little | 6, leave to use TEST |
| 8 | Ticket0's staff and customer pages move; its own reconnect code goes; the studio's preview is live | One mechanism, proven in production | 7 |
| 9 | The same for a scope that runs as a facet | Facets can be switched on without losing live pages | 6, before facets serve an app that watches |

PR 6 is the large one. If it passes about 1,500 lines it is split between the filter with its passes and the budgets,
and nothing is switched on until both are in. No PR adds a permission key, a role or a schema change in any app.

## 15. How this design changed

Two independent readers looked for the case where an earlier version fails, and the owner's questions changed its shape.

| What was wrong or asked | What changed |
|---|---|
| Answers were pushed over the socket. Both readers found holes around it: an ended session, suspension, scrubbing, an app's own routes, limits. | Data travels over HTTP only (§2). |
| Could several reads share a request? | Yes, and it made the line above affordable (§3). |
| The library had a store of its own and no TanStack. | A core without a store, and Query as an adapter. DB was built as a second one, to test the surface (§6). |
| Lists that hide rows give a different cursor and a different length on every run, so every commit "changed" them and told people when others work. | No cursors, no random stop (§3). The clock is held still when comparing (§5). |
| One person could fill a scope with requests over the socket, and one read could hold the writers for ten turns. | An allowance per person, and a read that costs more than a turn is polled (§8). |
| Every wake ran every read again. | The durable revision is kept with the socket (§4). |
| "A hint costs twice as much" compared time inside the scope with time measured outside it. | The numbers, here and in the spike (§8). |
| The sleep table showed the best case only. At thirty tabs the socket cost what polling does. | Shared moments, and the range in question 1 (§8). |
| A fault in the filter could not be told from an ordinary change. | It is checked where the revision is known (§5), and counted in the shadow phase (§7). |
| A token held the scope's write revision, and an unmoved one meant "the same". Time, new code, a rewind and a move all break that. | The token is a hash of the answer, and an ask always runs the read (§3). The revision stays inside the object (§4). |
| A `full` read was left off the poll even where no socket watched it, and a read over the row limit was told "later" for ever. | Only a confirmed watch leaves the poll (§5). Such a read answers `alone` (§3). |
| The scope compared with the answer it last ran itself, so a change made and undone between two passes left a page on the one in between. | The page says which answer it holds, and that is what is compared (§4). |
| A read confirmed as `full` kept that mark when its data made it depend on time or on something outside. | Every run sets the mark again, and the page is told whenever it changes, from a pass or from `have` (§5). |
| The loop was told in pieces, and both faults above sat between two of them. | Two tables with every holder and every event (§5). |
| The facet case was one line. A simpler design was dismissed in a sentence. | Its own PR (§9, §14), and question 1 (§12). |
