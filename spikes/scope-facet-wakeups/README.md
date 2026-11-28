# Scope facets: alarms, WebSockets and the script's own isolate (the spike)

Evidence for [#3466](https://github.com/substrat-run/substrat/issues/3466), Track B of
[broker-and-tenant-isolation.md](../../docs/rfc/broker-and-tenant-isolation.md) (§6.4, §6.5). A scope
runs as a facet loaded through the Worker Loader, and a platform supervisor holds its alarm and its
sockets. This spike asks whether that shape keeps the guarantees of transactions, the outbox and live
reads. The sibling spike on the kernel's cold start and memory in a loaded isolate reports separately.

Only the findings are kept here. The experiment code ran from commit `f6484e0c4` (full sha
`f6484e0c4b95b7147837a8494f1899599aa80d7b`), the first commit of this spike's PR. That PR's commits
hold it, and GitHub keeps them under the PR's `refs/pull/<n>/head` whether or not the PR merges.
The paths named below (`src/supervisor.mjs`, `probes.mjs`, `RUNBOOK.md`, …) are in that commit,
not in this tree.

## How it was run

**Locally only.** Six runs on 2026-11-28 and 2026-11-29, on macOS arm64. Three ran on workerd
`1.20260730.1` through Miniflare `4.20260730.0` (the pin the earlier facet spikes used, still the
latest stable Miniflare). Three ran on workerd `1.20261127.1` through `wrangler dev --local` 4.169.0,
the runtime current wrangler ships with. Each run used fresh objects and passed all 19 checks, and
the two runtimes agreed on every qualitative answer. Two shake-out runs before them are not counted.

**The deployed half has not run.** The brief allows uploads only to the Workers for Platforms test
account. The records of D-70's runs call it "a test account, which ran nothing else" and never name
it, and the account that hosts production is off limits. So nothing was uploaded to any account and
nothing needs removing. `RUNBOOK.md` in the probe commit is the deployed run, for whoever holds that
credential.

The probe has three parts:

- **The script.** A "generated" entry: a route table as `model.json` would emit it, importing no app
  code. A `Supervisor` Durable Object holds the one alarm (moved only earlier, as `scope-do.ts` does)
  and hibernatable WebSockets. A `Sink` object gives a crash an outbound message to send.
- **The facet.** A stand-in for the kernel plus a module, loaded inert from a Text module under
  loader id `scope:<version>:closed`, with `globalOutbound: null` and an empty env. Each operation
  writes, in one `transactionSync`, an item, its outbox row and a commit sequence number.
- **The app's own routes.** Loaded as a stateless isolate (`getEntrypoint()`), with no env and no
  network. Its module tries to leave marks the script's isolate could see: a global, a polluted
  `Object.prototype` and a wrapped `JSON.parse`.

A crash is `ctx.abort()` on the supervisor, which resets the whole object, facets included, at a
chosen point. A write counts as held when an alarm later delivered its outbox row. As found earlier
(PR #2978), an abort with no outbound message before it loses writes that have not yet been
flushed. The probe crashes both with and without such a message, so it can tell an unflushed write
from a write that never happened.

## Verdicts

| Question | Local verdict | Deployed |
| --- | --- | --- |
| An alarm set **in the same commit** as an outbox row cannot be lost | **Does not hold as stated.** No such commit exists: a facet cannot set an alarm, and the supervisor's alarm lives in another database | not shown |
| An outbox row is never left without an alarm (what the question is for) | **Holds**, but only if the supervisor arms before it calls the facet | not shown |
| Alarms forwarded to the facet | **Holds** | not shown |
| WebSockets through the supervisor, hibernation included, without breaking transactions, the outbox or live reads | **Holds** if the supervisor holds the sockets and live readers resume from a sequence cursor. **Does not hold** for sockets the facet accepts itself | not shown |
| The script's own isolate runs only platform code (§6.4) | **Holds** for a hand-written route table and app routes in a loaded isolate | not shown |
| What the docs do not say (alarms, concurrency, limits, price) | Measured where a local run can measure it (below) | not shown |

### 1. Alarm and outbox row: two databases, not one commit

**A facet cannot hold an alarm.** `ctx.storage.setAlarm` inside a facet's `transactionSync` throws,
so the whole operation fails and nothing commits. That happened in all six runs:

| workerd | Error |
| --- | --- |
| 1.20260730 | `alarms are not yet implemented for SQLite-backed Durable Objects` |
| 1.20261127 | `Facets currently cannot set alarms.` |

The newer text says facets specifically. The Agents SDK docs agree that "facets do not have independent
alarm slots". The Dynamic Workers facet page says nothing about alarms.

**Supervisor and facet commit separately.** The supervisor wrote one row and the facet another, then
the object was reset with no outbound message:

| Order | Supervisor row | Facet row | Runs |
| --- | --- | --- | --- |
| facet first, then supervisor | **lost** | kept | 6 of 6 |
| supervisor first, then the facet call | kept | kept | 6 of 6 |
| either order, outbound message before the reset | kept | kept | 6 of 6 |

The facet's commit is durable on its own. A supervisor write made after it can be lost while the
facet's row survives. The second row of the table suggests a call into the facet waits for the
supervisor's pending writes the way an outbound message does under the output gate. The docs say
nothing about it, so the design below does not rely on it.

**Crash points.** One write, an alarm due 300 ms later, a reset at the point named. Each row held in
six of six runs.

| Order | Reset at | Outcome |
| --- | --- | --- |
| naive: facet commits, then supervisor `setAlarm` | no reset (control) | delivered |
| naive | after the facet commits, before `setAlarm` | **stranded**: row committed, no alarm ever |
| naive | right after `setAlarm`, no outbound message | **stranded**: the alarm was not flushed |
| naive | after `setAlarm` and an outbound message | delivered |
| **pre-armed**: `setAlarm`, then `storage.sync()`, then the facet | after the facet commits | delivered |
| pre-armed, without `sync()` | after the facet commits | delivered (see the output-gate note above) |
| pre-armed + `sync()` | before the facet is called | harmless: the alarm fires and finds nothing |
| pre-armed + `sync()` | none, but the operation throws | harmless: no row, the alarm finds nothing |

**The order that holds.** Before any call that may write an outbox row (every mutation does, since
every mutation emits), the supervisor arms its alarm if none is set earlier, then `await
storage.sync()`, then calls the facet. After the call it moves the alarm to the facet's next due time.
In `alarm()` it asks the facet to drain, then arms for whatever comes next. The cost is an alarm that
sometimes fires for nothing, plus one billed row write per `setAlarm` (DO pricing). Locally `sync()`
cost nothing measurable. Over 20 writes per mode, per run, the median and maximum were:

| Mode | workerd 1.20261127 | workerd 1.20260730 |
| --- | --- | --- |
| naive | 4–6 ms / 13–25 ms | 1–2 ms / 8–23 ms |
| pre-armed | 4–5 ms / 16–31 ms | 1 ms / 10–13 ms |
| pre-armed + `sync()` | 4–5 ms / 14 ms | 1–2 ms / 9–12 ms |

**Retries.** A drain that throws on its first attempt was retried by the runtime and delivered
(`retryCount` 0, then 1), in six of six runs. The docs cap these retries at six with backoff. A
handler that re-arms *before* it drains, rather than after, does not depend on that cap. Running out
of retries was not tested.

### 2. Alarms forwarded to the facet

The supervisor's `alarm()` calls the facet's drain over RPC. With the facet restarted under new code
(`v2`) between the write and the alarm, the alarm delivered through the `v2` code (6 of 6). After a
reset, a pre-armed alarm woke a fresh object, which loaded the facet again and drained it (the crash
rows above). **Holds.**

### 3. WebSockets through the supervisor, hibernation included

The supervisor accepts each socket with `ctx.acceptWebSocket` and keeps the subscription on the
socket's attachment, as `scope-do.ts` does. A message runs its operation in the facet's
`transactionSync`, the same path as an HTTP call. The push goes out after the facet returns. Six of
six runs:

- Ten writes sent at once over one socket were all acked. The other socket got the ten changes in
  commit-sequence order.
- A write that rolled back was refused to its sender and never pushed to a reader.
- `setWebSocketAutoResponse('ping', 'pong')` answered without the handler.
- **A facet restart, as in a rollout, keeps the sockets.** They stay with the supervisor, and the next
  message reached the `v2` code.
- **Hibernation.** After 15 s idle with only hibernatable sockets open, both the supervisor and the
  facet had been evicted and revived (new instance markers, on both runtimes). The sockets stayed
  open with their attachments. A write through one socket was then pushed to another socket that
  had idled with it, so the roster rebuilt from `ctx.getWebSockets()`. A 2 s idle in a shake-out run
  evicted nothing.
- **A reset closes every socket (1006).** A write that committed in the facet just before the reset
  was never pushed. A new socket asking for everything after the last sequence it had seen read it
  back. So a live reader must resume from a cursor, and a lost push costs a refetch, never data.

**Sockets the facet accepts itself.** `ctx.acceptWebSocket` works in a facet (the hibernation API,
not `accept()`), and messages reach it. But a facet restart closed its socket with 1006 and the next
message got no answer (6 of 6). So a rollout would drop every live reader. **The supervisor holds the
sockets**, as RFC §6.2 already says.

### 4. The script's own isolate runs only platform code

In six of six runs:

- The entry's route table sent `POST /api/items` to the scope operation and refused a path it does
  not hold.
- The app's route answered from a loaded isolate whose env was empty and whose `fetch()` threw.
- After the app's module ran, the script's isolate showed none of its marks: no global, no
  `Object.prototype.__appPolluted`, and a native `JSON.parse`.
- `wrangler deploy --dry-run` showed the scope and app code as separate Text modules. The script's
  own module contains neither.

**Holds** for the shape. **Not shown:** an entry actually generated from `model.json` (that is
#3378 / D-76), a real vertical's Hono app moved into a loaded isolate, and the cost of that extra hop
per request, which this spike did not time.

### 5. What the documentation does not say, measured locally

**Facet and parent concurrency: one thread.** CPU in the facet stalls the supervisor. Each figure is
the range over three runs:

| Probe | workerd 1.20261127 | workerd 1.20260730 |
| --- | --- | --- |
| Supervisor ping, idle | 4–13 ms | 2–21 ms |
| Supervisor ping, sent 80 ms into 600 ms of facet CPU | **526–565 ms** | **522–546 ms** |
| Facet ping, same | 526–748 ms | 521–522 ms |
| Supervisor ping, while the facet awaits a 600 ms timer | 4–6 ms | 2–3 ms |
| Facet ping, same | 4–7 ms | 2 ms |
| One facet, 400 ms of CPU | 405–431 ms | 402 ms |
| Two facets at once, 400 ms each, one loader id | 898–1 052 ms | 817–821 ms |
| Two facets at once, 400 ms each, two loader ids | 907–1 064 ms | 804–834 ms |

The supervisor and its facets take turns on one thread. Waits interleave the way calls in one Durable
Object always have, but CPU does not, even across loader ids. So a facet's CPU holds up the
supervisor's alarm, socket accepts and envelope checks for as long as it runs. What bounds that is a
CPU limit per facet call. The docs offer `limits.cpuMs` on a Dynamic Worker, and say local workerd
does not enforce it, so it can only be measured deployed.

**Limits, from the docs read on 2026-11-29.**

- Any number of facets per object.
- A Durable Object may have "up to ten distinct Dynamic Workers with in-flight requests"; it was four
  until 2026-08-28.
- Storage per facet: the docs say nothing.
- Memory of a loaded worker: the docs say nothing.

**Price.** The Dynamic Workers pricing page bills Dynamic Workers created daily, requests and CPU,
with 1 000 a month included and $0.002 per Dynamic Worker per day beyond that. It says a Dynamic
Worker "is uniquely identified by its Worker ID and code". Nothing says how a facet's storage or
duration is billed. The deployed runbook answers per id against per isolate directly: about 25
objects per run share five loader ids.

**The fallback** (scopes as today) is untouched. This spike changed no platform package.

## What follows for the design

1. **The supervisor owns the alarm, and arms before it calls.** Arm the alarm if none is set earlier,
   `await storage.sync()`, call the facet, then move the alarm to the facet's next due time. In
   `alarm()`, re-arm first, then drain. A facet's own alarm is refused on today's runtimes, so it is
   no option even later without a new measurement.
2. **The supervisor owns the sockets.** A facet's sockets do not survive a rollout. A live reader
   resumes from a commit sequence, which costs a refetch after a reset, never data.
3. **CPU in the facet is CPU of the whole object.** Track B needs a per-call CPU limit on the facet,
   measured deployed, or a slow operation delays every wake of its scope.
4. **The script entry is platform code.** The shape holds; generating it is #3378's work.

## Not shown

- Anything on the edge: a deployed run is the runbook's, and waits on the test account.
- Whether Cloudflare bills per loader id or per isolate (the runbook measures it).
- Eviction and hibernation timing on the edge (the local runtime evicted within 15 s).
- Whether a call into the facet is held by the supervisor's output gate by design.
- An alarm that runs out of its six retries.
- The kernel's real scope class in a facet, which belongs to the sibling spike.
