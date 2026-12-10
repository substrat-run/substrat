---
status: proposed
layer: kernel
description: "How every Substrat app gets pages that stay current without hand-written API calls or polling code. A page names the declared reads it shows; the scope runs them again after a commit, as the same person, and sends only answers that changed. One function answers a set of reads in one moment; a poll and a socket are two ways to trigger it. Covers where each part lives, what a read depends on and how it is never silently stale, optimistic writes, withdrawn and given access, load with measured numbers, deploys, both hosts, the typed client for every app, and the PR plan. Proposes K-78 and D-95. Design only. #4361."
---

# RFC: live pages and the typed client

**Status:** proposed. Nothing here is built. · **Tracking:** [#4361](https://github.com/substrat-run/substrat/issues/4361)
· **Records proposed:** [K-78](../decisions/K-078-a-page-is-kept-current-by-running-its-reads-again-as-the-person-and-a-watch-tells-nothing-the-same-read-would-not.md),
[D-95](../decisions/D-095-the-browser-client-is-generated-for-every-app-and-is-part-of-the-surface-a-release-is-held-to.md)
· **Evidence:** [spikes/live-rerun](../../spikes/live-rerun/README.md)

## Questions for the owner

1. **May the live channel carry data, under the rule "a watch tells you nothing that the same read
   would not"?** Today's rule is that a frame is a hint and never data. *Recommended: yes.* The scope
   runs the read again as that person, through the same checks, so the new rule is at least as strict.
   *If no:* everything below still works, but each change makes every open page send a request, and
   people see it one round trip later.
2. **Do we go on to the socket, or stop at polling?** The first half of this design (PRs 4 and 5)
   polls, and is complete without a socket. *Recommended: go on.* A page that polls every 10 seconds
   keeps its scope awake, about $1 a month for each scope used in office hours. With a socket the same
   scope costs $0.05 to $0.20. Others' changes arrive in about a second instead of up to ten (§6). *If
   no:* §3.2, the lease and PRs 6 to 9 go away, and no app code changes.
3. **How long may an open page go on receiving after its person is signed out somewhere else?**
   *Recommended: five minutes.* A shorter time means more reconnects. Withdrawn access and a suspension
   the scope has been told about are not this question: they take effect on the next answer.
4. **Is the browser client part of what a release is held to?** *Recommended: yes*, for an app that
   declares one (D-95). A push with a stale client is then refused, as one with a stale `openapi.json`
   is. *If no:* the check lives in each app's CI, and an app without CI ships a client that is wrong.
5. **Are hand-written API calls in an app's pages refused?** *Recommended: refused in scaffolded and
   studio apps, a warning elsewhere for now.* A single call can opt out with a written reason.
   *Refused everywhere* would stop pushes of apps that exist today.
6. **A new public package, `@substrat-run/app-client`, Apache-2.0.** *Recommended: yes.* It has no
   runtime dependency and ships inside customers' browser bundles, so it has to be permissive. Its
   first publish to npm needs you to set it up. *If no:* the library is copied into each app, and a fix
   reaches nobody.

## The short version

A page says which declared reads it shows. That is all an app author writes. The platform keeps the
answers current.

- **One function does the work.** The scope answers a set of reads in one transaction, so they agree
  with each other, and leaves out every answer the page already has. Both hosts have it.
- **Two things can trigger it.** A poll does: the page asks. A commit does: the scope asks on the
  page's behalf and sends over a socket. Nothing else differs between a live page and a polled one.
- **A commit makes every watched read suspect.** Knowing which tables a read used only lets the scope
  skip runs. Where it does not know, it runs. If it is ever wrong, the page is put right within five
  minutes and the fault is logged (§4).
- **The client is generated**, so no path, parameter or type is written by hand.

```ts
import { api, reads } from './api.generated.js';           // generated, imports nothing
import { live, act } from '@substrat-run/app-client/lit';  // one small library

items = live(this, () => reads.listItems({ listId: this.listId }));

// in the template: this.items.data, this.items.status, this.items.more()

await act(api.addItem({ listId, text }), {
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
| Sending the answer costs the scope more than sending a hint | No. A little less, measured, and it saves the request (§6). |
| Generated clients are redeployed on their own schedule | Mostly not. An app's page ships in the same release as its worker. The mismatch that does occur is an open tab that is older than the server (§7). |

Two more limits of today's channel matter here. It drops everything past 200 events in one commit. And
the frame about a withdrawn permission is withheld from the one person whose page must change.

## 2. Where each part lives

| Part | Home | Why there |
|---|---|---|
| `readTogether`: answer a set of declared reads in one transaction, always rolled back | the scope-host contract in `kernel`, implemented by both adapters | It needs the operation table, the checks and the transaction. It knows no domain. |
| Which tables a read used | the one SQL handle the hosted scope object already passes every statement through | One place, so no path can be forgotten. The pure host polls and does not need it. |
| Sockets, what is suspect, pacing | `adapter-cloudflare`, the scope object | Only that object knows when a commit happened, and only it can hold a socket while asleep. Where a scope runs as a facet this splits in two (§7). |
| `POST /api/watch` and its upgrade | `vertical-host`, `mountWatch` | Sign-in, the routed scope and the origin check are already there. |
| Mounting it | the generated entry (`model-emit`) | An app author writes nothing. |
| `reads.…` descriptors beside the typed calls | the generated client (`model-emit`) | They are facts from the model. The file still imports nothing: a descriptor is a plain object. |
| Cache, reconnect, optimistic writes, `live`, `act` | a new package, `packages/app-client`, Apache-2.0 | It is behaviour, not facts, so it must be fixable without re-emitting every app. |
| Tables | `elements`: `TableSource` gains one optional `subscribe` | Structural types on both sides. Neither package imports the other. |
| `substrat client [--check]`; `substrat serve` passing sockets | `cli` | Outside apps have no other tool. |

The three layers hold. The kernel learns no entity, engines change nothing, and the vertical still owns
every screen.

**The library has no dependency.** It has an entry for Lit and one for React, each small, each with its
framework as an optional peer. TanStack's query core was weighed: 9.6 kB compressed, good at
de-duplicating, retrying and expiring. What we would switch off is most of the rest: its refetch
timers, its chained page queries, its way of rolling back a failed write. What we need, it lacks: an
answer that arrives unasked, several answers applied at one moment, and "this answer includes your
write". The library keeps its own store and hides it, so this choice can be reversed without touching
an app.

## 3. How it works

### 3.1 The exchange

The same two messages travel as a `POST /api/watch` and over a socket on the same path.

```jsonc
// page → scope
{ "v": 1,
  "watch": [{ "id": "a", "operation": "todo/list-items", "input": { "listId": "…" }, "pages": 2, "have": "k3…" }],
  "unwatch": ["b"],
  "sync": 7 }

// scope → page
{ "v": 1,
  "answers": [{ "id": "a", "result": { … }, "token": "p9…", "live": "full" }],
  "synced": 7 }
```

- `have` is the token of the answer the page shows. A read whose answer is the same is left out. The
  scope makes the token: a hash of the answer and the scope's write revision, sealed, so the page can
  neither read nor compare it.
- An answer is a `result`, a `problem` (the same problem document the HTTP route gives), or, on a
  socket only, `changed` with no result, when the result is over 256 kB. **The rule every client must
  keep: an answer it does not understand means "ask again with a POST".** That rule is what lets the
  exchange grow. A later server may send a difference instead of a whole result, to clients that say
  they accept one.
- Every answer in one message comes from one transaction, and the library applies them together. So
  reads that arrive together agree. A page too heavy for one turn (§6) gets two messages, each from its
  own moment. A read that waits on another app (K-76) is answered in a message of its own.

**The same data has to give the same token.** Today it would not. A list that hides rows hands out a
sealed cursor with a random part and an expiry, so two runs over unchanged data differ. A watch therefore
has no cursors. A page that wants more asks for one page more (`pages: 3`), the scope walks from the
start, and the answer says only whether there is another. The token is taken over the rows, the count
and that yes or no. No cursor can expire under a page that has been open for an hour.

Such a list also stops after a random number of rows looked at, today, so that a person cannot measure
what is hidden. A watched run does not use that stop, because it would give two answers for the same
data. It goes on until the pages are full or the data ends. If it reaches the run limit first (§6), the
read is too heavy to watch and is polled. It never says "no more" because it gave up.

The first time a watched read changes, it is run twice, with the same clock. If the two runs differ, the
read is not a function of its data (it uses a random value, say), and it is polled (§4). A read that
then changes in several passes in a row is tested again.

On a socket, the scope keeps what it needs in the socket's attachment, which survives sleep: the watch
list, and for each watch the hash, the write revision it was checked at, the clock it was run with and
whether it was found unstable.

### 3.2 What happens after a commit

1. Every write goes through the scope object's SQL handle, which counts a durable revision in the same
   transaction. This includes writes no operation made: a changed role, a projected grant, an erasure.
   The handle also notes in memory which tables were written at which revision, from which revision on.
   The few writes that count no revision today are not the scope's data, with one exception: the platform
   telling the scope that it is suspended, or no longer is. That delivery queues a pass itself.
2. The writer gets its answer. Today's channel makes the writer wait for the fan-out; this does not.
3. A pass is queued behind the writes that are waiting. A watch is clean if the revision has not moved
   since it was checked, or if the notes show that none of its tables were written since. Everything else
   is suspect and is run, as the person, in a transaction that is rolled back. What changed is sent.
4. Writes get their turn between the pass's turns (§6).

**Nothing rests on memory.** After a sleep, a crash or new code the notes are gone, and the durable
revision decides: unmoved means clean, moved means suspect. A failed pass leaves the old revision in the
attachment, so the next one covers it. A restore closes the scope's sockets, since it can turn the
revision back.

### 3.3 "Are we level?"

`sync` asks the scope to answer every suspect read of this socket now and then say `synced`. One verb
covers three needs:

- **After a person's own write.** The page sends `sync` once the write has answered. Whatever arrives
  before `synced` includes the write, so the optimistic version can go. No version number is needed, and
  none is sent: a counter would show anyone how busy the scope is.
- **After a reconnect.** The page sends its watches with the tokens it has. Nothing can have been
  missed, because the comparison is between answers, not between positions in a stream.
- **As the interval** for reads that are not fully live (§4).

`synced` covers the write and the consumers in the same scope, which run before the writer is answered.
It does not cover what the write set off elsewhere: a message to another app, a job, a process. That
arrives as its own change later.

**The scope says `received` at once, and `synced` when it is done.** Ten seconds without `received` means
the socket is dead, whatever the keep-alive says. The page drops it and asks with a `POST`. A `synced`
that takes long means only that the scope is busy, and the page waits: leaving then would add load
exactly when there is too much of it.

## 4. What a read depends on

**The base rule is that every commit makes every read suspect.** On its own that is correct for
everything that lives in the scope's database, and it needs no analysis. Everything below only saves
work.

**Recorded while the read runs, not declared or derived.** The read's SQL goes through one handle. The
table names in its text are collected there, the kernel's own tables included, so the grants and roles
a check looked at are part of the record. The census in the spike found no read among 2,362 that opened
a table its text did not name. A write is matched by its named tables, closed over the schema's triggers
and foreign keys; 86 of 1,035 writes need that closure. A text the scanner cannot read, or a view,
counts as "everything".

Recording beats the two alternatives for a plain reason. A declaration is a second description of the
handler, and it goes stale in silence. A derivation from the model covers the reads the kernel composes
and none of the others.

| Kind of read | What happens |
|---|---|
| A list, a join, engine data, a count, a search | All of it is tables in the scope. Recorded. |
| A read that narrows row by row | Its checks read the grant tables. Recorded, and run again for that person. |
| A read that uses the time (`ctx.now()`), or a grant that expires | Marked `partly`. Nothing commits when time passes. |
| A read that uses something outside the scope (a person's profile, entitlements read from the directory, a wait on another app under K-76), or SQLite's own clock | Marked `partly`, and never run on a commit. |

The mark is set where the value is read, not per member of `OperationContext`. The same `ctx.check` reads
the scope's own tables in one deployment and asks the directory in another, and only the second is
`partly`. In that deployment a withdrawn grant shows within a minute, not on the next pass. The person's
verified address is kept with the watch, so a read that uses it answers as it
does over HTTP.

**How a `partly` live read is kept current.**

- *It uses the time.* On a commit it is run with the clock held where it stood at the last answer. A
  difference is then a difference in data, so it is run again with the real clock and sent. Otherwise a
  report that prints its own end time would "change" on every commit, and tell its reader when others
  work. The price: a report over "everything until now" does not see a row newer than its last answer
  until the interval. It is live for changes to old rows and a minute late for new ones.
- *It uses something outside the scope, or is not stable.* It is never run on a commit, only when the
  page asks. So a hundred pages never become a hundred outward calls per write.
- The library sends `sync` for both every 60 seconds while the page is visible, and after focus. That is
  the freshness such a page has today, and the app can read the state (`items.live`). It is never silent.

**A fully live read is checked too.** Just before a socket's lease ends (§5), the scope runs its reads
once whatever the notes say, as long as the person has allowance left (§6). The revision each was checked
at is still at hand there. So if a read changed while the notes called it clean, the notes were wrong, and
the scope logs a defect. That log is how we will know in production that the rule holds.

Two kinds of read cannot be watched on a socket, and say so instead of going stale. One that writes,
since it would cause itself. One that costs more than a turn (§6); the SQL handle stops it at the limit,
not after. Both are polled.

## 5. Consistency and permissions

**Optimistic writes are a layer, not an edit.** The last answer from the server is kept untouched. Each
pending write adds a function on top. When `synced` arrives, or the write fails, its function is
removed. Two writes in flight never undo each other, which a saved copy to roll back to would. A write
carries an idempotency key, so one whose reply was lost can be sent again. An operation may opt out of
keys; the generated client says which do, and for those a lost reply is shown as unknown and not retried.

**Pages while rows move.** A watch says how many pages are loaded. The scope walks them again from the
start in the same transaction, so no row is shown twice or skipped. A list with more than 500 rows loaded
is not sent over the socket. The page asks for it with a `POST`, after its own writes and on the interval.

**Access.** The scope runs the read as the person every time.

| Event | What the open page sees |
|---|---|
| Access withdrawn | Where the scope holds its own grants, as a hosted one does, the grant tables changed, so the read runs and is refused. The page gets that refusal and drops the data. The list it came from runs too, and loses its row. |
| Access given | The same, the other way. A refusal is an answer like any other, so a watch on a refused read stays and turns into data. |
| The session ends | The socket is closed at the time the sign-in said. Already so today. |
| Signed out in this browser | The library closes the socket and empties its store, in every tab of the app. |
| Signed out elsewhere | **A lease** of at most five minutes from the handshake. After it the scope runs and sends nothing on that socket, and a socket past its lease does not count against the person's eight. A visible page knows the time and reconnects before it, through the router and sign-in, which answer as they would for any request. Nothing tells an old session that something changed. Leases in a scope end at shared moments, so one wake serves every tab. |
| The tenant is suspended | The platform already delivers a scope's lifecycle into the scope. Each pass reads it first, and a suspended scope runs nothing and leaves every watch as it was. If that delivery has not arrived, the lease and the router's own bound (D-77) add up to about ten minutes. |
| The person comes from another app (K-63) | Their standing may be 300 seconds old at the handshake. The lease ends when that answer does, so the two do not add up. |
| A staff member impersonating | No socket. The page polls, and the session is checked again on every request. |
| A person is erased | Erasure writes through the same handle. Pages showing their data get a new answer. |
| A preview or a copy of the scope | Another object, with no sockets. Nothing is carried over. |
| The scope moves to a facet or another script | Its sockets close with "try again later". The page reconnects to the new place with its tokens. |

**The rule, stated so it can be tested:** *for every message a person receives on a watch, the same read
sent as a request at that moment would have given them at least as much.* What follows from it:

- Only operations the app's own entry serves as `GET` can be watched. The worker sends that list with the
  handshake, so the scope refuses what the routes do not serve.
- A gate in front of the route must hold on a watch too. The scope applies the entitlement an operation
  needs, the guards, and the refusal for a trashed record, on every run. An app can also put its own
  route or middleware in front of a declared `GET`. The mount then leaves that read off the list and says
  so at start. The platform's own middleware, such as the request log, does not count.
- A change the person cannot see sends nothing. Not even "something changed", since that would tell them
  when others work.
- The platform scrubs the answer exactly as the HTTP route does. An app that rewrites its HTTP answers
  by hand (`respond`) does not get the watch route unless it says the raw answer is safe.
- Where a person picks one of several sites in the app, the choice travels in the watch address and is
  resolved at the handshake, because a browser cannot set a header on a socket.

The socket keeps today's origin check: a page on another site cannot open one with the person's cookie.

**What is recorded.** A pass writes one log line: which reads, how many runs, rows read, messages sent.
`ctx.log` inside a run the page did not ask for is counted and not written. A refusal goes to the denial
log once, when an answer turns into one.

## 6. Load and cost

**The case: one list open in 200 tabs, ten writes a second.** From the spike, in local workerd. The
ratios matter, the milliseconds are not production's. Time is counted inside the scope, the same way in
each row.

| To bring 200 pages up to date once | Scope time | Rows read | Requests |
|---|---|---|---|
| A hint, and each page reads again | 200 checks + 200 reads ≈ **90 ms** | 116,000 | 200 through router, worker and scope |
| The scope runs each person's read and sends it | 200 runs + sending ≈ **72 ms** | 116,000 | 0 |
| The same, one run shared by everyone allowed | 1 run + 200 checks + sending ≈ **26 ms** | 6,400 | 0 |

Sending the answer is not much cheaper than a hint for the scope. What it saves is 200 requests and a
round trip.

Done for every write, the first two rows would take 0.7 to 0.9 seconds of work every second. So:

- **Writes are coalesced.** One pass covers every commit before it. A pass starts at most every 250 ms.
- **Passes take at most a tenth of the scope.** The gap to the next one is nine times what the last one
  cost. In the second row that is one pass every 0.7 s, and the writers keep the rest.
- **A pass works in turns of bounded size**, counted in rows and statements, about 20 ms. One read is
  never split, so a read that costs more than a turn by itself is not watched on a socket. That is what
  makes it true that a writer waits for one turn at most. The scope's queue has no priorities, so this
  bound is the writers' protection. A `POST` may cost more, up to 50,000 rows read, as a heavy read may
  today.
- **Every run a person asks for is charged to an allowance**, in rows and statements a minute, across all
  their sockets: a new watch, a `sync`, a reconnect, a `POST`. Messages on a socket never pass the router,
  where requests are limited. Past the allowance a `POST` gets a `429`, and a socket message is answered in
  the next pass. One `sync` is in flight per socket, and later ones are folded into it. Within the
  allowance a `sync` is answered outside the pass, so the person who wrote does not wait.
- **Cost is counted, not timed.** In a deployed Worker the clock stands still during synchronous work,
  so code that times itself measures zero. It works locally, which is why it is written down here.
- **One run for many readers** applies where the kernel composes the read itself (`derive: 'list'` or
  `'get'`), the permission does not narrow, and no guard is declared. The kernel then knows the answer
  depends on the person only through the check. Any other handler may look at who is asking, so it runs
  per person. In the demos that declare routes, 16 of 87 reads qualify.

**Two bad cases remain.** `todo/my-lists` with 50 lists checks each one: 5.7 ms a run. With 200 tabs a
pass is 1.1 s of work, so the tenth allows one every 11 seconds. The page is right, and late, and the
writers are unaffected. And the filter knows tables, not rows: with 200 tabs on 200 *different* lists, an
item added to one makes all 200 suspect. The runs find no change and nothing is sent, but they are run,
and cannot be shared.

**What it costs**, for one hour of that load at one pass a second, from Cloudflare's published prices
(an estimate, not a bill):

| | Requests | Rows read | Total |
|---|---|---|---|
| Hint and read again | $0.32 | $0.42 | $0.74 |
| Run and send | 0 | $0.42 | $0.42 |
| Shared run | 0 | $0.02 | $0.02 |

Outgoing messages are free. Incoming ones count as a twentieth of a request.

**The ordinary case matters more: a page that is open while little happens.** An object sleeps after ten
seconds without an event, and a sleeping one is not billed for time, its open sockets included. The
keep-alive is answered without waking it.

| One scope, used 8 hours a day, 22 days | Object awake | Estimate a month |
|---|---|---|
| Poll every 10 s, any number of tabs | all of it | about $1.00, and requests |
| Poll every 60 s, one tab | a sixth | about $0.17 |
| Socket, every read fully live | a thirtieth to a fifteenth | $0.04 to $0.07 |
| Socket, one read `partly` live | about a fifth | about $0.20 |

The socket rows hold for one tab or thirty, because leases end at shared moments and intervals are
aligned the same way. With each tab on its own clock, thirty of them would keep the object awake all day,
and the socket would cost what polling does. Both figures are for time awake only, and a busy scope is
awake anyway.

**A tenant at rest still costs storage only (D-79).** A tab hidden for five minutes closes its socket and
comes back on focus with its tokens. The scope sets no timer for any of this. With no visible page there
is nothing.

**Limits**, each ending in polling and never in an error on the page: one turn per read, 8 sockets per
person (as today), 32 watches per socket, 2 kB of input per watch, 16 kB for a socket's whole list.

**Not measured:** anything deployed. Before the socket is on by default I would like to run this load in
TEST, and will ask first.

## 7. Deploys, old tabs, renamed entities and facets

An app's page and worker ship together. What can differ is an open tab and a newer server, or after a
rollback an older one.

- **A promote does not drop a sleeping socket.** Cloudflare keeps it and lets the object wake on the new
  code. So attachments carry the version of the code that wrote them. Another version makes every watch
  suspect, because new code may answer differently, and the page gets what changed.
- **A rollback to code from before the socket is the dangerous one.** That code skips a socket it cannot
  read and still answers its keep-alive, so the socket looks alive and is dead. Two things cover it: the
  attachment has a shape the old code cannot mistake for its own feed, and old code never says `received`
  (§3.3), so the page leaves. A page that only looks, and never writes, leaves at its next reconnect,
  within five minutes.
- **The library learns that the app is newer** than the page and offers it to the app (`app.outdated`).
  It does not reload on its own: a person may be writing.
- **A field added** is ignored by the old page, as in any HTTP answer. K-65 already forbids removing or
  retyping one inside a major.
- **An operation that is gone** answers with the same 404 as its route. The page shows that one read as
  unavailable and marks itself outdated.
- **The exchange has its own number, `v`.** Within a number only additions are allowed. A server speaks
  its own and the one before. A tab older than that is told to reload, and keeps showing what it has.
- **A worker without the route** answers 404, for an app that updated its page's library and not its
  `vertical-host`. The library says which version is needed. The CLI refuses the pair at push.
- **Reconnects are spread** over ten seconds at random, so a restart or a shared lease does not meet 200 of
  them at once. A reconnect with a token runs only what is suspect, as after a sleep.

**When a scope runs as a facet**, which no deployed scope does yet, the supervisor holds the sockets and
the facet runs the reads and knows what was written. A facet can restart while the sockets live on. So
every answer from the facet carries its write revision and an id for its start, and the supervisor, which
sees every call, decides from those whether a pass is due. The facet cannot start one itself. This is work
of its own, and its own PR.

## 8. Both hosts

`readTogether` is on the scope-host contract, so both adapters have it, and one suite in
`packages/contract-tests` holds both to the same answers: one moment, refusals as answers, nothing
written survives, the same data gives the same token, pages, and the `partly` mark. Which commit makes
which read suspect is the hosted adapter's own suite, since only it sends unasked.

The pure SQLite host serves `POST /api/watch`, runs every read it is asked for, and answers the upgrade
with `501`, as today. A self-hosted page polls every 60 seconds and after each own write, through the
same library and the same app code. Giving it sockets later is a trigger, not a design.

`substrat serve` runs the hosted path in workerd but its local router drops upgrades. It learns to pass
them, and the scaffold's Vite proxy gets `ws: true`. Then live pages work on a developer's machine.

## 9. The typed client for everyone

Today `pnpm lint:client` renders the client, for four demos and the dashboard, inside this repository
only. The scaffold and the studio's apps call a generic `/api/invoke` with strings.

- **Emitting.** `substrat client` renders it with the `model-emit` the project pins, as `substrat entry`
  does. The same model gives the same bytes.
- **Refusing drift.** `substrat client --check` locally, the same check in `substrat surface --check`,
  and in the platform's build (D-95).
- **Scaffold and studio.** `create-substrat` gets a small page on the typed client. `portal-starter`,
  which the studio copies, loses its untyped `invoke` and `pagedRead`. The studio re-emits the client
  after a turn, as it does the entry.
- **Refusing hand-written calls.** A `boundary-lint` rule over an app's page source refuses a `fetch` or
  `new WebSocket` to the app's own `/api`, outside the generated file. `/api/me` and file uploads get a
  place in the client, since those are the calls people write today. An exception is a comment with a
  reason.
- **An existing app moves in four steps, each useful alone:** declare `substrat.client`; replace calls
  the rule points at; re-emit the entry, which mounts the watch route; change a fetch to `live(…)` one
  screen at a time. An app that stops after step two has lost nothing. An app whose operations declare no
  routes starts by declaring them; Shop, Meridian and Manyfold are there today.

The new `reads` part changes what the emitter writes, so it comes with a new `model-emit` version, and
an app gets it when it moves its pin.

## 10. The alternatives

| | What it is | Where it fails |
|---|---|---|
| **Entity hints** (today) | Say which record changed; the page decides what to read again | Needs a permission path from every record to its readers, and an event for every change. Misses withdrawn access. The page must know which reads a record affects. |
| **"Something changed"** | One nudge per commit to everyone | Correct and simple. Tells every reader when others work, and turns each commit into one request per open page. |
| **Hints from a re-run** | Run the read, send only "yours changed" | Correct. Pays for the run twice and for the request. This is what remains if question 1 is answered no. |
| **Run and send** (chosen) | Run the read as the person, send a changed answer | Costs a run per reader where it cannot be shared. Convex works this way. |
| **Row changes and kept queries** | Work out from each changed row how each answer changes | Cheapest at large scale. Needs our own query language. Handlers here are code with permission checks in them. |
| **A synced local database** | Replicate rows to the browser, query there | Excellent offline. Permissions must become row filters, withdrawn data is already on the device, and the operation stops being the only door. |
| **Server-sent events** | A one-way stream | Keeps the object awake, and billed, for as long as a page is open. |
| **Polling alone** | PRs 4 and 5 and nothing more | The strongest alternative, below. |

**The case for stopping at polling** is good, and it is why the plan is cut there. A 10-second poll and an
immediate `sync` after one's own write need no passes, no lease, no attachments and no facet split. The
token holds the write revision, so a poll after no write runs no read. It survives every
rollback. For the 200-tab hour it costs less than the socket: about $0.07. Two things speak for going on.
The common case is the open and quiet page, and there polling is the dear one, since it never lets the
object sleep; that is the cost which grows with every customer. And ten seconds is visible to two people
who look at the same list. A third is taste: the issue asks for pages that react.

**Why this one lasts.** An app names a read and gets its current answer. It never learns how. A hint, a
whole answer, a difference, or a smarter engine can replace what is underneath, without a change to app
code, the model or a permission.

**What would change my mind:**

- Deployed runs cost more than the request they save. Then send `changed` without the result, which every
  client already understands.
- Real apps have screens whose reads are heavy, per person, and watched by hundreds. Then the kernel
  needs to compose more reads, or keep query state for those it composes.
- A customer needs to work offline. That is a different product and would sit beside this one.
- The check at reconnect finds misses. Then the table filter goes, and every commit runs every read until
  the cause is known.

## 11. What we deliberately do not build

- Offline work, a local database, or merging of edits.
- Presence, cursors, typing indicators. They are not reads.
- Token-by-token assistant answers. Those have their own stream ([assistant.md](assistant.md)).
- Live reads across scopes or apps. A read that waits on another app is `partly` live.
- Live routes for anyone but a signed-in person: no capability links, no service accounts, no other apps.
- A way for an app to push a message of its own.
- Ticket0's website widget stays on `GET /api/live`. Its reader holds no permission, and the site it sits
  on is not ours. That route is kept as it is and gets no new features.

## 12. The plan

| PR | Contents | Useful alone because | Needs |
|---|---|---|---|
| 1 | `substrat client [--check]`; the check in `substrat surface` | An outside app gets a typed client | nothing |
| 2 | The client in the scaffold, `portal-starter` and the studio; the rule against hand-written calls | Apps built from today have no untyped calls | 1, question 5 |
| 3 | The client in the platform build's check | Nobody ships a stale client | question 4 |
| 4 | `readTogether` on both hosts, its contract suite, pages without cursors, `POST /api/watch` mounted by the entry | One request and one moment per page | nothing, see below |
| 5 | `@substrat-run/app-client` on polling; `reads` in the client; Todo moved to it | Optimistic writes, right after every own write, no refresh code in an app | 4, question 6 |
| 6 | The socket on the scope object: the filter, passes, budgets, the lease; `substrat serve` passes upgrades; Todo with two browsers, Ada and Björn on one shared list, the withdrawn share included | Others' changes appear by themselves | 5, questions 1 to 3 |
| 7 | One run for many readers; the load of §6 run in TEST, off by default until then | Large teams cost little | 6, leave to use TEST |
| 8 | Ticket0's staff and customer pages move; its own reconnect code goes; the studio's preview is live | One mechanism, proven in production | 7 |
| 9 | The same for a scope that runs as a facet | Facets can be switched on without losing live pages | 6, before facets serve an app that watches |

PR 1 depends on no question here and can start now. PR 4 carries answers over an ordinary request, so it
does not depend on question 1 either.

PR 6 is the large one. If it passes about 1,500 lines it is split between the filter with its passes and
the lease with its budgets, and nothing is switched on until both are in.

The migration and permission checkpoints are not touched: no new key, no role, no schema change in any
app.

## 13. What an independent reader changed

A reader who got this document and the code, and none of the reasoning behind it, looked for the case
where the design fails. These are the changes that came out of it.

| What was wrong | What changed |
|---|---|
| Lists that hide rows give a different cursor on every run. Every commit would have "changed" them, for everyone, and told people when others work. Todo's front page was one. | A watch has no cursors (§3.1). The clock is held still when comparing (§4). |
| `sync` went around the limit on passes, and one person could fill a scope with it. | A budget per person, turns bounded by rows and statements, the row limit enforced inside the run (§6). |
| A rollback to older code left sockets that looked alive and were dead. | A `sync` without an answer ends the socket (§3.3, §7). |
| The lease and the router's bound for suspension add up. I had called them the same. | Each pass reads the scope's own lifecycle; the lease ends with a borrowed person's standing (§5). |
| The message that asked an old session to reconnect told it that something had changed. | Nothing is said. The page knows the time itself (§5). |
| Every wake ran every read again, with nothing written. | The durable write revision is kept with the socket (§3.2). |
| "A hint costs twice as much" compared time inside the scope with time measured outside it. It is about a quarter more. | The numbers, here, in K-78 and in the spike. The argument now rests on requests, the round trip and sleep (§6). |
| Marking `OperationContext` members as inside or outside the scope does not work; `ctx.check` is both. | The mark is set where the value is read. Outward reads are never run on a commit (§4). |
| A watch skipped the entitlement gate, guards, an app's own routes, and the choice of site. | All four (§5, §6). |
| The facet case was one line in a table. | Its own part and its own PR (§7, §12). |
| A simpler design was dismissed in a sentence. | Argued, costed, and put to the owner as question 2 (§10). |

The same reader then read the result, and found these in the corrections:

| What was wrong | What changed |
|---|---|
| Lists that hide rows also stop at a random point, so they were still unstable, and a fixed stop would have cut them short. | A watched run goes on until it is done or too heavy (§3.1). |
| One read could take ten turns, so "a writer waits for one turn" was false. | A read that costs more than a turn is not watched (§6). |
| A busy scope would have been taken for a dead one, and everyone would have reconnected into it. | `received` and `synced` are two answers (§3.3). |
| The budget covered `sync` and nothing else. | It covers every run a person asks for (§6). |
| The sleep table showed the best case only. At thirty tabs the socket cost what polling does. | Shared lease ends, two more rows, and question 2 says the range (§6). |
| The check on the filter could not tell a fault from an ordinary change. | It runs before the lease ends, where the revision is known (§4). |
