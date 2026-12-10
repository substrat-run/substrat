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
   *If no:* everything below still works, but every change makes every open page send a full request.
   With 200 pages open that costs the scope about twice as much time (§6).
2. **How long may an open page go on receiving changes after a tenant is suspended, or the person is
   signed out somewhere else?** *Recommended: five minutes*, the same bound D-77 set for routing and
   suspension. *Shorter* means more reconnects. *Longer* means a page outlives a suspension by more
   than its routes do. Withdrawn access is not this question: it takes effect on the next answer.
3. **Is the browser client part of what a release is held to?** *Recommended: yes*, for an app that
   declares one (D-95). A push with a stale client is then refused, as one with a stale `openapi.json`
   is. *If no:* the check lives in each app's CI, and an app without CI ships a client that lies.
4. **Are hand-written API calls in an app's pages refused?** *Recommended: refused in scaffolded and
   studio apps, a warning elsewhere for now.* A single call can opt out with a written reason.
   *Refused everywhere* would stop pushes of apps that exist today.
5. **A new public package, `@substrat-run/app-client`, Apache-2.0.** *Recommended: yes.* It has no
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
  skip runs it can prove unneeded. A gap in that knowledge costs a run, never a stale page.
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
| Sending the answer costs the scope more than sending a hint | The opposite, measured (§6). |
| Generated clients are redeployed on their own schedule | Mostly not. An app's page ships in the same release as its worker. The mismatch that does occur is an open tab that is older than the server (§7). |

Two more limits of today's channel matter here. It drops everything past 200 events in one commit. And
the frame about a withdrawn permission is withheld from the one person whose page must change.

## 2. Where each part lives

| Part | Home | Why there |
|---|---|---|
| `readTogether`: answer a set of declared reads in one transaction, always rolled back | the scope-host contract in `kernel`, implemented by both adapters | It needs the operation table, the checks and the transaction. It knows no domain. |
| Which tables a read used | the one SQL handle each adapter already passes every statement through | One place, so no path can be forgotten. |
| Sockets, what is suspect, pacing | `adapter-cloudflare`, the scope object (the supervisor when the scope runs as a facet) | Only that object knows when a commit happened, and only it can hold a socket while asleep. |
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
  token is a hash the scope made; the page never computes one.
- An answer is a `result`, a `problem` (the same problem document the HTTP route gives), or `changed`
  with no result, when the result is over 256 kB. **The rule every client must keep: an answer it does
  not understand means "ask again with a POST".** That rule is what lets the exchange grow. A later
  server may send a difference instead of a whole result, to clients that say they accept one.
- Every answer in one message comes from one transaction. The library applies them together, so two
  reads on a page never show two moments.

On a socket, the scope keeps the watch list and their tokens in the socket's attachment, which survives
sleep. It sends again whenever a commit changes an answer.

### 3.2 What happens after a commit

1. Any write through the scope's SQL handle marks the watches that may be affected. This includes writes
   no operation made: a changed role, a projected grant, an erasure, a restore.
2. The writer gets its answer. Today's channel makes the writer wait for the fan-out; this does not.
3. A pass is queued behind the writes that are waiting. It takes one socket at a time: run that
   socket's suspect reads in one transaction, roll back, compare tokens, send what changed. Writes get
   their turn between sockets.
4. A pass that fails leaves its marks in place and runs again.

The marks are in memory. If they are lost while the object sleeps, every watch is suspect, which costs
one run each.

### 3.3 "Are we level?"

`sync` asks the scope to answer every suspect read of this socket now and then say `synced`. One verb
covers three needs:

- **After a person's own write.** The page sends `sync` once the write has answered. Whatever arrives
  before `synced` includes the write, so the optimistic version can go. No version number is needed, and
  none is sent: a counter would show anyone how busy the scope is.
- **After a reconnect.** The page sends its watches with the tokens it has. Nothing can have been
  missed, because the comparison is between answers, not between positions in a stream.
- **As the floor.** See §4.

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
| A read that uses the time (`ctx.now()`, or SQLite's own clock), or a grant that expires | Marked `partly`. Nothing commits when time passes. |
| A read that uses something outside the scope (a person's profile, entitlements read from the directory, a wait on another app under K-76) | Marked `partly`. |

Every member of `OperationContext` either goes through the SQL handle or sets the `partly` mark. A
contract test lists the members, so a new one cannot be added without saying which.

**A `partly` live read is kept current by asking.** The library sends `sync` every 60 seconds while the
page is visible, and after focus. That is the freshness such a page has today, and the state is readable
(`items.live`), so it is never silent.

**A fully live read is checked too, every ten minutes while visible.** If that check finds a change the
marks had missed, the scope logs it as a defect. That log is how we know in production that the rule
holds. The interval can grow when it has stayed empty.

Two reads cannot be watched, and say so instead of going stale. One that writes: the run is rolled back
and the watch refused, since it would otherwise cause itself. One that is too heavy: over 50,000 rows
read in a run. Both are polled.

## 5. Consistency and permissions

**Optimistic writes are a layer, not an edit.** The last answer from the server is kept untouched. Each
pending write adds a function on top. When `synced` arrives, or the write fails, its function is
removed. Two writes in flight never undo each other, which a saved copy to roll back to would. Every
write carries an idempotency key, so one whose reply was lost can be sent again.

**Pages while rows move.** A watch says how many pages are loaded. The scope walks them again from the
start in the same transaction, so no row is shown twice or skipped. Above 500 rows, the pages past the
limit are fetched when asked for and the list is marked `partly`.

**Access.** The scope runs the read as the person every time.

| Event | What the open page sees |
|---|---|
| Access withdrawn | The grant tables changed, so the read runs and is refused. The page gets that refusal and drops the data. The list it came from runs too, and loses its row. |
| Access given | The same, the other way. A refusal is an answer like any other, so a watch on a refused read stays and turns into data. |
| The session ends | The socket is closed at the time the sign-in said. Already so today. |
| Signed out in this browser | The library closes the socket and empties its store, in every tab of the app. |
| Signed out elsewhere, or the tenant is suspended | **A lease.** Five minutes after the handshake the scope sends no more data. When there is something to send, it says `renew`. The page reconnects through the router and sign-in, which decide. An idle page renews nothing and costs nothing. |
| A staff member impersonating | No socket. The page polls, so every read goes through the door that records it. |
| A person is erased | Erasure writes through the same handle. Pages showing their data get a new answer. |
| A preview or a copy of the scope | Another object, with no sockets. Nothing is carried over. |
| The scope moves to a facet or another script | Its sockets close with "try again later". The page reconnects to the new place with its tokens. |

**The rule, stated so it can be tested:** *for every message a person receives on a watch, the same read
sent as a request at that moment would have given them at least as much.* Three consequences:

- Only operations the app's own entry serves as `GET` can be watched. Both the routes and the scope
  class take that list from the same declaration.
- A change the person cannot see sends nothing. Not even "something changed", since that would tell them
  when others work.
- The platform scrubs the answer exactly as the HTTP route does. An app that rewrites its HTTP answers
  by hand (`respond`) does not get the watch route unless it says the raw answer is safe.

The socket keeps today's origin check: a page on another site cannot open one with the person's cookie.

A watched run that is refused writes one row to the denial log, when the answer turns into a refusal,
and not one per run.

## 6. Load and cost

**The case: one list open in 200 tabs, ten writes a second.** From the spike, in local workerd; the
ratios matter, the milliseconds are not production's.

| To bring 200 pages up to date once | Scope time | Rows read | Requests |
|---|---|---|---|
| A hint, and each page reads again | 200 checks + 200 reads ≈ **137 ms** | 116,000 | 200 through router, worker and scope |
| The scope runs each person's read and sends it | 200 runs + sending ≈ **72 ms** | 116,000 | 0 |
| The same, one run shared by everyone allowed | 1 run + 200 checks + sending ≈ **26 ms** | 6,400 | 0 |

Without coalescing, ten writes a second would need 1.4 seconds of work every second in the first row.
It does not run at all. So:

- **Writes are coalesced.** One pass covers every commit before it. A pass starts at most every 250 ms.
- **Passes take at most a tenth of the scope.** The gap to the next one is nine times what the last one
  cost. In the second row that is one pass every 0.7 s. The writers still have 90 % of the scope, and
  wait for at most one socket's reads.
- **Cost is counted in runs and rows read, not by the clock.** In a deployed Worker the clock stands
  still during synchronous work, so code that times itself measures zero. It works locally, which is why
  it is written down here.
- **The person who wrote does not wait for the pass.** Their `sync` is answered on its own.
- **One run for many readers** applies where the kernel composes the read itself (`derive: 'list'` or
  `'get'`) and the permission does not narrow. The kernel then knows the answer depends on the person
  only through the check. A hand-written handler may look at who is asking, so it runs per person. In
  the demos that declare routes, 16 of 71 reads qualify.

**The bad case that remains.** `todo/my-lists` with 50 lists checks each one: 5.7 ms a run. With 200
tabs a pass is 1.1 s of work, so the tenth allows one every 11 seconds. The page is right, and late, and
the writers are unaffected. An app that needs better declares a read the kernel can compose.

**What it costs**, for one hour of that load at one pass a second, from Cloudflare's published prices
(an estimate, not a bill):

| | Requests | Rows read | Total |
|---|---|---|---|
| Hint and read again | $0.32 | $0.42 | $0.74 |
| Run and send | 0 | $0.42 | $0.42 |
| Shared run | 0 | $0.02 | $0.02 |

Outgoing messages are free. Incoming ones count as a twentieth of a request. A sleeping object with open
sockets is not billed for time, and the keep-alive is answered without waking it.

**A tenant at rest still costs storage only (D-79).** A tab that has been hidden for five minutes closes
its socket and comes back on focus with its tokens. With no visible page there is no socket and no timer
at all.

**Limits**, each ending in polling and never in an error on the page: 8 sockets per person (as today), 32
watches per socket, 2 kB of input per watch, 16 kB for a socket's whole list.

**Not measured:** anything deployed. Before the socket is on by default I would like to run this load in
TEST, and will ask first.

## 7. Deploys, old tabs and renamed entities

An app's page and worker ship together. What can differ is an open tab and a newer server, or after a
rollback an older one.

- **A promote does not drop a sleeping socket.** Cloudflare keeps it and lets the object wake on the new
  code. So attachments carry a format number. One the code does not know closes the socket, and the page
  reconnects.
- **After a promote every watch is suspect**, because the new code may answer differently. The page gets
  what changed.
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
- **Reconnects are spread** over ten seconds at random, so a restart does not meet 200 of them at once.

## 8. Both hosts

`readTogether` is on the scope-host contract, so both adapters have it, and one suite in
`packages/contract-tests` holds both to the same answers: one moment, refusals as answers, no writes
survive, tokens, pages, the `partly` mark, and which commits make which read suspect.

The pure SQLite host serves `POST /api/watch` and answers the upgrade with `501`, as today. A
self-hosted page polls every 60 seconds and after each own write, through the same library and the same
app code. Giving it sockets later is a trigger, not a design.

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
  screen at a time. An app that stops after step two has lost nothing.

The new `reads` part changes what the emitter writes, so it comes with a new `model-emit` version, and
an app gets it when it moves its pin.

## 10. The alternatives

| | What it is | Where it fails |
|---|---|---|
| **Entity hints** (today) | Say which record changed; the page decides what to read again | Needs a permission path from every record to its readers, and an event for every change. Misses withdrawn access. The page must know which reads a record affects. |
| **"Something changed"** | One nudge per commit to everyone | Correct and simple. Tells every reader when others work, and turns each commit into one request per open page. |
| **Hints from a re-run** | Run the read, send only "yours changed" | Correct. Pays for the run and then for the request. This is what remains if question 1 is answered no. |
| **Run and send** (chosen) | Run the read as the person, send a changed answer | Costs a run per reader where it cannot be shared. Convex works this way. |
| **Row changes and kept queries** | Work out from each changed row how each answer changes | Cheapest at large scale. Needs our own query language. Handlers here are code with permission checks in them. |
| **A synced local database** | Replicate rows to the browser, query there | Excellent offline. Permissions must become row filters, withdrawn data is already on the device, and the operation stops being the only door. |
| **Server-sent events** | A one-way stream | Keeps the object awake, and billed, for as long as a page is open. |
| **Polling with a token** | The `POST` alone | Not rejected: it is the first half of this design and what everything falls back to. Its cost is constant and it is always late. |

**Why this one lasts.** An app names a read and gets its current answer. It never learns how. A hint, a
whole answer, a difference, or a smarter engine can replace what is underneath, without a change to app
code, the model or a permission.

**What would change my mind:**

- Deployed runs cost more than the request they save. Then send `changed` without the result, which every
  client already understands.
- Real apps have screens whose reads are heavy, per person, and watched by hundreds. Then the kernel
  needs to compose more reads, or keep query state for those it composes.
- A customer needs to work offline. That is a different product and would sit beside this one.
- The ten-minute check finds misses. Then the table filter goes, and every commit runs every read until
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
| 2 | The client in the scaffold, `portal-starter` and the studio; the rule against hand-written calls | Apps built from today have no untyped calls | 1, question 4 |
| 3 | The client in the platform build's check | Nobody ships a stale client | question 3 |
| 4 | `readTogether` on both hosts, its contract suite, `POST /api/watch` mounted by the entry | One request and one moment per page | question 1 |
| 5 | `@substrat-run/app-client` on polling; `reads` in the client; Todo moved to it | Optimistic writes, right after every own write, no refresh code in an app | 4, question 5 |
| 6 | The socket: marks, passes, the lease; `substrat serve` passes upgrades; Todo with two browsers, Ada and Björn on one shared list, the withdrawn share included | Others' changes appear by themselves | 5, question 2 |
| 7 | One run for many readers; the load of §6 run in TEST | Large teams cost little | 6, leave to use TEST |
| 8 | Ticket0's staff and customer pages move; its own reconnect code goes; the studio's preview is live | One mechanism, proven in production | 6 |

PR 1 depends on no question here and can start now.

The migration and permission checkpoints are not touched: no new key, no role, no schema change in any
app.
