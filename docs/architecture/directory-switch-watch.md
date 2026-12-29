---
status: building
layer: plan
description: The cost guard for turning on the directory split's switches, and the runbook that watches each one — what the plan test and the apply budget hold, and the stop rule applied hour by hour after every switch.
---

# Turning on a directory-split switch without the bill finding it first

> **Target architecture — this document describes one part of the target.** Whether each part of the
> directory split is decided, and how much of it is built, is in
> [target §10](../target-architecture.md#10-the-platforms-own-data-at-scale).

On 2026-12-19 the dual-write ([K-68](../decisions/K-068-the-control-plane-directory-is-a-small-global-registry-and-one-directory-object-per-tenant.md)
step 3b) was on in production and two `ORDER BY … LIMIT` reads with no index for the order ran on every
apply. Their cost grew with the table, not the page: about 2.5 billion rows read an hour, 60–70 USD a day,
unseen for two days (#4927). Rows read cost 0.001 USD per million, so a read of a growing table is the
cheapest line of code in the repository to get wrong and the last place anyone looks. Step A1 of the
retirement plan puts three things in front of every switch, so the next one is found by a test, then by a
budget, then by the first hour of the bill, in that order.

## 1. The plan test (`directory-query-plans.test.ts`)

Runs the dual-write, its claims, the backfill, the comparison, a tenant's summary projection and an app's
install index against objects that hold rows, records every statement each Durable Object runs, and asks
SQLite for its `EXPLAIN QUERY PLAN`. A statement fails the test if its plan has a step that

- reads a table whole (`SCAN <table>`, through an index or not) and no `LIMIT` ends it,
- sorts rows no index has put in order (`USE TEMP B-TREE FOR ORDER BY`), or
- has the shape `(a, b) IN (SELECT …)`, whatever its plan here (next paragraph).

**The plan here is not always the plan there.** On 2026-12-22 the mirror was turned on in production and read
about 0.45 million rows per apply, with this test and the budget below both green. The tombstone prune was one
`DELETE … WHERE (tbl, row_key) IN (SELECT … LIMIT 100)`. The workerd the suites run searches the key; the SQLite
Cloudflare runs scans the whole table and filters it by the list, so every apply read every version row the object
held, with nothing to prune. Measured in the test environment: 13 359 rows read in a table of 13 358, while the
inner select read 1. The newest workerd on npm plans it like the old one, so a newer runtime does not close the
gap. The shape is refused instead, and section 3 measures the test environment before production.

What it does not fail: a scan of a recursive CTE, `json_each` or the schema; a keyset page read in index
order that a `LIMIT` stops (its first page is the first rows); a one-row insert.

Everything else that is allowed is named in `ALLOWED` in the test, each entry with the reason, and of two
kinds. **`bounded`**: small by construction (a row per owner or per mirrored table, a queue that is empty at
rest, the one tenant a tenant's object holds). **`finding`**: a read whose cost grows with a table that grows,
found the day the test was written and kept so that the next one fails instead of joining it. A finding
leaves the list by getting an index, never by widening an entry; an entry that matches no statement fails
the test, so the list cannot outlive what it excused.

The statements are the ones the scenario ran. A path the scenario does not reach is not judged, and a
trigger's own body is not a statement the objects run (a trigger shows up in a plan only as the statement
that fires it). A new component that talks SQL belongs in the scenario in the PR that adds it.

### What the first run found

The pages the backfill and the comparison read of a tenant's rows, per table: 26 reads in three findings.
14 tables were read by `tenant_id` and sorted by the key for every page, so a tenant's backfill of one table
cost pages × that tenant's rows in it. 9 were walked in key order while a filter on `tenant_id` rejected other
tenants' rows on the way, so a tenant late in key order read the table up to its rows. 3 looked up the
tenant's connections once per page with no index on them.

Step A2 fixed all 26 and removed the findings, so a page of any of them is again an index range that ends at
its `LIMIT`. Two changes:

- **The directory's page indexes** (`MIRROR_PAGE_INDEXES` in `directory-mirror.ts`): one on
  `(tenant_id, key)` for each of 21 tables, `_substrat_connections` included, which is what the three
  connection tables' pages find their tenant's connections through. The directory builds them after its
  schema; a directory object holds one tenant and builds none.
  `directory-page-indexes.test.ts` measures what building them costs a directory that is already full.
  The first construction after the deploy reads each table once, plus once more for the sort that feeds
  the index (2 × rows read). It writes one index entry per row and rewrites no table. Every construction
  after that builds nothing.
- **One `IN` in place of an `OR`** for the two tables whose owner is one of two things: `lifecycle_revisions`
  (the tenant's subject or its scopes') and `peer_bindings` (the tenant's own bindings, or a binding into one
  of its scopes). SQLite reads an OR of two lookups in no key order and sorted it on every page. It walks an
  `IN` list in key order. `peer_bindings`' list is the tenant and every tenant that binds into it, so the
  page reads those tenants' other bindings too and leaves them out.

Also kept as findings, smaller: `directory_mirror_outbox` has no index on its target and the comparison reads
it once per page (empty at rest, O(burst) while it drains), and an object's status counts its whole version
table (staff reads only, never an apply).

## 2. The apply budget (`directory-apply-budget.test.ts`)

One batch applied to a tenant object and to the registry, first with every bookkeeping table at 20 rows
and then grown to 4 000 (parked changes, releases, version rows with tombstones, crossings). The rows the
batch **read** (the sum of the cursors' `rowsRead`, which is what Cloudflare bills) must stay inside
`APPLY_ROWS_READ_BUDGET` (500 plus 30 a change) and must not exceed the small object's by more than the
bounded pages an apply is allowed (parked retry 50, tombstone prune 100, releases and crossings 20 each).
It counts with the plans of the workerd it runs in, so a statement Cloudflare plans differently passes it.
Measured since the prune deletes by key: 285 rows in a tenant object and 258 in the registry for the grown
objects, against 152 and 98 for the small ones. Remove #4927's index and the same batch reads 8 477 rows: the test fails by naming
the statement.

The budget moves only with a reason in the PR. A statement added to the apply path that reads a page is
a change to the base; one that reads a table is the failure.

## 3. Watching a switch (`scripts/directory-switch-watch.mjs`)

The owner's rule (2026-12-21): **STOP when an hour reads more than 10 times the hour before the switch, or
more than 50 million rows.** STOP has one meaning: turn off the switch you just turned on. Only the owner
turns a switch on in production, one at a time, and an hour passes between two.

```bash
# right after the switch, then once an hour for the first day
node scripts/directory-switch-watch.mjs --switch DIRECTORY_MIRROR --at 2026-12-22T09:20:00Z
node scripts/directory-switch-watch.mjs --switch DIRECTORY_MIRROR --at 2026-12-22T09:20:00Z --env test
```

It reads `durableObjectsPeriodicGroups` summed per namespace and hour for `ControlPlaneDO`,
`TenantDirectoryDO`, `DirectoryRegistryDO` and `AppInstallIndexDO`, from the hour before the switch (the
baseline) to now, prints each hour with its ratio, and exits **0** within the rule, **3** on STOP, **2** on a
usage or credential error. `--json` prints the verdict; `--from-file <rows.json>` judges rows you already
have. Credentials come from the environment or the secrets file, never the command line
(`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, else `CF_API_TOKEN` and `CF_ACCOUNT_ID` in
`secrets/platform.<env>.env`). It only reads.

Under each hour it prints what the rule does not judge, on a line of its own:

```
  2026-12-22T10:00:00.000Z       41,000,000  1.0×  ok
      written 280,000 · calls 18,000 · read/call 2,278 · cpu/call 7.2 ms · memory p99.9 57 MB · 0.34 USD
…
Cost a day, from 2026-12-22T10:00:00.000Z × 24 (rowsRead, rowsWritten, durationGbS, requests): 10.99 USD, of which the switch adds 6.09 USD.
```

- **written**: rows written. They cost 1.00 USD a million, a thousand times a row read, and the mirror's cost
  is mostly writes: each mirrored change is a queue row written and deleted in the directory and the row and its
  version written in an object.
- **calls** and **read/call**: Durable Object requests (`durableObjectsInvocationsAdaptiveGroups`, sampled), and
  rows read divided by them. This is step 0's quotient below, read rather than worked out by hand.
- **cpu/call**: Cloudflare's `cpuTime` (microseconds) per call. The control-plane script sets
  `limits.cpu_ms` to 300 000, so a call is cut at 5 minutes of CPU, not the default 30 s.
- **memory p99.9**: the largest object's p99.9 of `memoryUsageBytes` in the hour. An isolate holds 128 MB; the
  whole-directory backup ran out of it until it was paged (#2868). Over 75 % is printed as a `NOTE` on the hour.
- **USD**: rows read, rows written, duration (GB-s) and calls at Cloudflare's list prices past the monthly
  allowance (`PRICE_USD` in `tools/switch-watch.mjs`, read 2026-12-24). **Cost a day** is the last complete
  hour after the switch's own, times 24, for all four namespaces, and what that adds over the hour before.

None of these changes the exit code: the rule is the owner's, and it is rows read. The calls, CPU and memory
come from queries of their own; one Cloudflare refuses is printed as `note: … not read` and the rule is still
judged. A figure that was not read is left off the line, never shown as 0.

One thing is added to the rule, and `--floor 0` removes it: a namespace's baseline counts as at least
5 million rows an hour. A namespace the switch brings to life (a tenant object reads nothing before its mirror
is on) has a baseline near zero, so any hour of work would be "more than ten times" it. With the floor it is
held to the 50 million ceiling instead, which is where a leak shows anyway: 5 million rows is half a cent.

The directory itself is held differently (agreed 2026-12-21): `ControlPlaneDO` reads 15 to 90 million rows
an hour with every switch off, so a flat 50 million would STOP every hour. It is held to **the hour before
plus 50 million**, and to ten times the hour before; the objects of the split are held to the flat ceiling.

The namespaces are found by listing the account's, and that list cannot be trusted to page: on 2026-12-21 its
`total_pages` said one page where there were several, and two reads of one page differed. The watch reads
pages until one comes back short, repeats the whole list up to three times, and stops with **2** if
`ControlPlaneDO`, `TenantDirectoryDO` or `DirectoryRegistryDO` is still missing, since a namespace it does
not find would be judged as reading nothing. `--namespace <class>=<id>` (repeatable) names one by hand;
the ids found are printed on every run. `AppInstallIndexDO` may be missing (a deploy binds it before any
object of it exists) and is then only noted.

Cloudflare's analytics lag: the current hour is partial and marked "so far", and the answer for the last
complete hour can arrive late. Judge the last complete hour at the top of each hour, and the partial one
only to see a leak early (a leak of 2.5 billion an hour is over the ceiling in the first minute).

### Stopping the mirror at once

`ControlPlaneDO` reads `DIRECTORY_MIRROR` once, when the object is built, and changing a secret does not
rebuild a running object at once. On 2026-12-22 it began mirroring four minutes after the switch was turned
on, and went on for four minutes after it was turned off, reading the whole time. So a STOP for the mirror,
its backfill or its comparison is this call first, and the switch second:

```
POST /api/directory-split/mirror   {"to": "stop"}      staff only, audited as setDirectoryMirrorStopped
```

No `substrat` command makes it yet, and the shared service token is refused. Make it from the browser console
of a tab signed in to the control plane's console as staff (`https://console.substrat.net`, or
`https://console-test.substrat.net`), where the request carries the staff session cookie and shows no token:

```js
await (await fetch('/api/directory-split/mirror', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"to":"stop"}' })).json()
// expected: { enabled: false, stopped: { at: '<now>', by: '<your staff actor>' } }
```

It reaches the object that is running. The mirror's triggers go in the same transaction, so nothing more is
queued, and a pass already running ends at its next batch or page: at most one is in flight. The answer, and
`GET /api/directory-split/backfill`, say `"enabled": false` with who stopped it and when. The stop is stored,
so it survives a restart **and a later `DIRECTORY_MIRROR=all`**: turning the switch on again mirrors nothing
until `{"to": "resume"}`. A resume counts as a new switch-on: the backfill fills every owner again. It is
refused (409) while a tenant is cut over or draining, since the mirror carries that tenant's fallback.

### The sequence per switch

The steps hold for every switch; the commands and the answers to expect are written out for the first three,
`DIRECTORY_MIRROR`, `DIRECTORY_BACKFILL` and `DIRECTORY_VERIFY`. Two kinds of call are in them. The watch
reads Cloudflare's analytics only. A staff read or the stop is made from the browser console of a tab signed in
to the control plane's console as staff, as above; `GET /api/directory-split/backfill?limit=1` answers
`{ mirror, backfill }` and `GET /api/directory-split/verify?limit=1` the comparison:

```js
await (await fetch('/api/directory-split/backfill?limit=1')).json()
await (await fetch('/api/directory-split/verify?limit=1')).json()
```

A switch is a secret of the control-plane script, set by the owner from `apps/control-plane` with
`printf <value> | npx wrangler secret put <SWITCH>` (`wrangler` answers `Success! Uploaded secret <SWITCH>`).
Off is the value `off`. A running directory object reads it when it is next built, a few minutes later.
One switch in step 4's order is not the control plane's: `LOGIN_TEAMS_FROM_KV` is read by the dashboard's
worker (`apps/dashboard/src/worker.ts`) and is set on the dashboard's script, from `apps/dashboard`.

0. **In the test environment, before production.** The switch has been on there for an hour with the code about to
   run in production. Run the watch over the last complete hours:

   ```bash
   node scripts/directory-switch-watch.mjs --switch DIRECTORY_MIRROR --env test --at <two hours ago, ISO> --json
   ```

   Read the last complete hour, per namespace. Go on only if all three hold:
   - **read/call** is hundreds of rows, or a few thousand where the export and projection switches are on (they
     read the schema per transaction). A quotient near the size of `directory_mirror_rows`, or one that rises by
     a row per applied row, is a table read whole: stop here. The test environment was reading its tables whole
     the same way when production was switched on on 2026-12-22, and nobody looked.
   - **memory p99.9** carries no `NOTE` (under 96 MB) in any namespace.
   - **Cost a day** is written down, with each namespace's rows written an hour. Production's addition is then
     estimated as the test environment's cost a day of `TenantDirectoryDO`, `DirectoryRegistryDO` and
     `AppInstallIndexDO` times production's `ControlPlaneDO` rows written an hour over the test environment's
     (both printed by the watch): the mirror writes in proportion to what the directory writes.
1. **Before the switch, in production.** Read which code production runs (no sign-in needed):

   ```bash
   gh run list --workflow release.yml --branch main --status success --limit 50 --json databaseId,headSha \
     --jq '.[] | "\(.databaseId) \(.headSha)"'   # then, newest first, the first run whose deploy step ran:
   gh run view <databaseId> --json jobs --jq '.jobs[].steps[] | select(.name=="Deploy control-plane") | .conclusion'
   git merge-base --is-ancestor 435f2ce98 <headSha> && git merge-base --is-ancestor c580b7150 <headSha> && echo ok
   ```

   Expected: `success`, then `ok` (the prune that deletes by key, #4958, and the stop above, #4959, are deployed).

   Then read what the switches are, from the staff console tab. They are secrets of the script, so no file in
   this repository shows production's values; only the running object does:

   ```js
   await (await fetch('/api/directory-split/backfill?limit=1')).json()   // expected: { mirror: { enabled: false }, backfill: { enabled: false } }
   await (await fetch('/api/directory-split/verify?limit=1')).json()     // expected: { enabled: false }
   await (await fetch('/api/directory-split/cutover?limit=1')).json()    // expected: { enabled: false }
   ```

   The cut-over answers `{ enabled: false }` only when its switch is off **and** no tenant is on or draining.
   An answer with `on` or `draining` above 0 means a tenant reads from its own object: stop here, since the
   mirror carries that tenant's fallback and the way back below does not hold. A mirror or backfill already
   `enabled: true` means a switch is on that this runbook did not turn on: stop and ask the owner.
   Then run the watch once with `--at` now: it prints the baseline hour per namespace. Keep the output.
2. **The owner turns the switch on**, and notes the time:
   - `DIRECTORY_MIRROR`: `printf all | npx wrangler secret put DIRECTORY_MIRROR`. Within ten minutes the backfill
     read answers `mirror.enabled: true`, `tables` naming every mirrored table with this `since`, `claimsDue: 0`,
     and `backfill: { enabled: false }`. `queued` may start above 0: turning the mirror off keeps its queue, so
     what 2026-12-22's hour left queued is sent now, at most 1 000 rows a call; it is back near 0 within the hour.
     `mirror: { enabled: false, stopped: { … } }` means a stop is stored: it holds until `{"to": "resume"}`, which
     only the owner asks for.
   - `DIRECTORY_BACKFILL` (a clean day after the mirror): `printf all | npx wrangler secret put DIRECTORY_BACKFILL`.
     Expected: `backfill.enabled: true`, a `run`, `filled` rising toward `tenants` with `registryFilled` true,
     `failing: 0`, and `finishedAt` set once every owner is filled. An owner in `failingSample` is retried every
     minute; one that keeps failing is a finding to report, not a STOP.
   - `DIRECTORY_VERIFY` (a clean day after the backfill finished): `printf on | npx wrangler secret put DIRECTORY_VERIFY`.
     Expected: `enabled: true`, a run that walks and finishes with every owner (each tenant and the registry) `verified`,
     `differing: 0`, `errored: 0`, and `nextRunAt` six hours on. A differing owner is read with
     `GET /api/directory-split/verify?owner=tenant:<id>` and reported; it is a correctness finding, not a STOP.
3. **Watch.** Run the watch at once, then at the top of every hour for 24 hours, with `--at` the noted time.
   **STOP** is the watch's exit **3**, and only that. At the first STOP: make the stop call above (expected
   `{ enabled: false, stopped: … }`), then turn the switch just turned on off (`printf off | npx wrangler secret
   put <SWITCH>`), say so, and keep the output. The stop call stops all three at once; turning the mirror on again
   afterwards is a `{"to": "resume"}` and a full backfill.
   Not a STOP, but no next switch until it is explained: an hour with a memory `NOTE`; `queued` not back near 0
   an hour after the switch; a backfill or comparison owner failing for more than an hour.
4. After a clean day, the next switch may be turned on. Their order is the plan's: `DIRECTORY_MIRROR`,
   `DIRECTORY_BACKFILL`, `DIRECTORY_VERIFY`, `DIRECTORY_TENANT_SUMMARY` (with its backfill),
   `DIRECTORY_INSTALL_INDEX` (with `…_READS`), `DIRECTORY_CONNECTION_LOOKUP`, `LOGIN_TEAMS_FROM_KV`,
   `DIRECTORY_CUTOVER`, `DIRECTORY_CUTOVER_AUTHORITY=registry`.

The way back from each of the first three, while no tenant is cut over (production sets no `DIRECTORY_CUTOVER`):

| Switch | Way back | What stays | Turning it on again |
|---|---|---|---|
| `DIRECTORY_MIRROR` | the stop call, then `off` | the objects' rows (read by nothing while no tenant is cut over), the directory's queue and version | a full backfill, since a run's signature holds when the mirror went on; after a stop call, `{"to": "resume"}` first |
| `DIRECTORY_BACKFILL` | `off` (minutes); the stop call if it must end now, which stops the mirror too | what it filled, kept current by the mirror | the run resumes where it stood |
| `DIRECTORY_VERIFY` | `off` (minutes); the stop call if it must end now | its last report | a new run at `nextRunAt` |
| `DIRECTORY_REFILL_REMOVE` | `off` (minutes); the page in flight may still remove | the copies already removed (they were surplus: the directory no longer held them) | the next refill page removes again; nothing runs until a refill does |

The seven later switches in step 4 are outside this runbook: each gets its own way back, written here, before
it is first turned on in production. Their trials in the test environment, in order, with what each must show and its way back there,
are in [directory-switch-trials.md](directory-switch-trials.md). One part of it is known now: for `DIRECTORY_CUTOVER` and
`DIRECTORY_CUTOVER_AUTHORITY`, the way back is to flip every tenant back and wait until none is draining
(`GET /api/directory-split/cutover` shows `on: 0` and `draining: 0`) before any switch below them is turned off.

Two things are never the way out: turning the mirror off while a tenant is cut over or draining, and
turning it off as a quick fix at all after step A9. Turning it off means a full backfill the next time it is
on, because a run's signature holds the time the mirror was switched on. Where a tenant is cut over, the way
back is to flip the tenants back first.

### Who makes each call

Every production step above is made by a person: the owner turns a switch on or off, and a staff member signed
in to the console makes the reads and the stop, each in their own name (the stop is audited as
`setDirectoryMirrorStopped` with their actor). No step is run by an agent or a script on a schedule. The watch
is the one command an agent may run for them, since it only reads Cloudflare's analytics, with credentials
from the environment or the secrets file.

## 4. What must be true before `DIRECTORY_MIRROR` in production

Read against `main` on 2026-12-24. The mirror, the backfill and the comparison are built; the test environment
has run them. That all three are off in production is the owner's account, and step 1's reads are what confirm
it before the switch. Nothing below says a production step has been taken.

| # | Precondition | How it is read | Met by code today |
|---|---|---|---|
| 1 | Production runs the apply that reads no table whole (#4955), the prune that deletes by key (#4958) and the stop call (#4959) | step 1's `gh` and `git merge-base` lines | **Yes, at the date above** (step 1 reads it again). The last deploy of the control plane, from `e7152ef21` (Version packages, #5029, 2026-12-23), contains all three. The rewind fixes after it (#5061, #5064) concern a cut-over tenant, and production has none |
| 2 | No statement on an apply reads a table whole, on the SQLite Cloudflare runs | step 0, read/call in the test environment | **Partly.** The plan test (§1) and the apply budget (§2) hold it in workerd; the plans there are not always the plans in production (§1), so only step 0's reading closes it |
| 3 | The directory object's memory: no pass holds more than a page | code: a backfill page stops at 100 rows or about 4 MiB (`BACKFILL_LIMITS`); the comparison's directory half holds 100 rows a page and sends digests; the dual-write's batch is 100 outbox rows; measured: step 0's memory p99.9 | **Partly.** The backfill and the comparison are bounded by bytes; the dual-write's batch is bounded by rows only, so a batch holds 100 times its largest row. `vertical_versions` (a manifest a row, about 18 KB on average in 2026-09, #2868) is the large one; a batch of 100 such rows is about 2 MB. The whole-directory backup that ran out of memory held every row at once (#2868); nothing in the mirror does. The memory reading closes it |
| 4 | CPU: no call is cut | code: `limits.cpu_ms` is 300 000 in `apps/control-plane/wrangler.jsonc`, for the worker and its Durable Objects, so the limit is 5 minutes, not the default 30 s; a dual-write flush is at most 1 000 rows, a backfill or comparison pass 20 pages of 100; measured: step 0's cpu/call | **Yes** by construction; the reading confirms it |
| 5 | Cost a day is known before the switch, not found on the bill | step 0's Cost a day, scaled by rows written; then the watch every hour | **Yes, with this change.** Before it the watch fetched rows written and dropped them. Rows written cost a thousand times rows read, and the mirror's cost is writes. The owner's rule still judges rows read only; there is no cost limit that STOPs |
| 6 | The way back is one call that reaches the running object, and a command to make it | §3, Stopping the mirror at once | **Yes**: `POST /api/directory-split/mirror {"to":"stop"}`, made from a staff console tab. There is no `substrat` command for it |
| 7 | No tenant is cut over, so turning the mirror off loses no fallback | step 1's `GET /api/directory-split/cutover`, expected `{ enabled: false }` (switch off and no tenant on or draining). A switch is a secret, so the repository's config cannot show it. The stop call also refuses (409) while any tenant is on | **By that reading only**: no code holds production's switch off |
| 8 | What the 2026-12-22 hour left behind is expected | the backfill read's `mirror.queued` right after the switch | **Yes**: the queue and the version were kept when the mirror was turned off; the queue drains at 1 000 rows a call. The objects hold what that hour sent, and the backfill's new run fills them again |

Open for the owner, none of them built:

- **A cost limit that STOPs.** The rule is rows read. A switch that writes too much passes it, and is seen only
  as the watch's Cost a day. A limit in USD a day added over the hour before would make it a STOP.
- **Memory as a STOP.** An hour over 75 % of the isolate is a `NOTE`. Whether it should STOP is the owner's.
- **A byte bound on the dual-write's batch**, like the backfill's 4 MiB. Not built: no measurement shows a
  batch near the limit, and step 0's memory reading is what would show it.
- **A `substrat` command for the stop and the reads**, so the way back is not typed into a browser console.

## Not here

- The indexes the findings need are not built by this; they are the directory's migration, with its own checkpoint.
- Step 3e's drain and the lake's machinery are not in the plan test's scenario. They are added when each
  switch's watch is first used in anger.
