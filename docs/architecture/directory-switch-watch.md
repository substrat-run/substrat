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

It reaches the object that is running. The mirror's triggers go in the same transaction, so nothing more is
queued, and a pass already running ends at its next batch or page: at most one is in flight. The answer, and
`GET /api/directory-split/backfill`, say `"enabled": false` with who stopped it and when. The stop is stored,
so it survives a restart **and a later `DIRECTORY_MIRROR=all`**: turning the switch on again mirrors nothing
until `{"to": "resume"}`. A resume counts as a new switch-on: the backfill fills every owner again. It is
refused (409) while a tenant is cut over or draining, since the mirror carries that tenant's fallback.

### The sequence per switch

0. The switch has been on in the test environment, with the code about to run in production, for an hour. Divide
   that hour's rows read by its calls, per object: a call reads hundreds of rows, or a few thousand where the
   export and projection switches are on (they read the schema per transaction). A quotient near the size of
   `directory_mirror_rows`, or one that rises by a row per applied row, is a table read whole: stop here. The
   test environment was reading its tables whole the same way when production was switched on, and nobody looked.
1. Run the watch once **before** the switch (`--at` now): it prints the baseline hour per namespace.
2. The owner turns the switch on in the environment. Note the time.
3. Run the watch at once, then every hour for 24 hours. At the first STOP: stop the mirror by the call above, turn
   the switch off, say so, and keep the output.
4. After a clean day, the next switch may be turned on. Their order is the plan's: `DIRECTORY_MIRROR`,
   `DIRECTORY_BACKFILL`, `DIRECTORY_VERIFY`, `DIRECTORY_TENANT_SUMMARY` (with its backfill),
   `DIRECTORY_INSTALL_INDEX` (with `…_READS`), `DIRECTORY_CONNECTION_LOOKUP`, `LOGIN_TEAMS_FROM_KV`,
   `DIRECTORY_CUTOVER`, `DIRECTORY_CUTOVER_AUTHORITY=registry`.

Two things are never the way out: turning the mirror off while a tenant is cut over or draining, and
turning it off as a quick fix at all after step A9. Turning it off means a full backfill the next time it is
on, because a run's signature holds the time the mirror was switched on. Where a tenant is cut over, the way
back is to flip the tenants back first.

### Calling a control plane

Every `substrat` call in the sequence names its control plane with `--cp <url>`, per call, and none of them
changes the stored login that is used without `--cp` (`substrat login --use` and a bare `substrat login`
are not part of it). In the test environment the standing mandate applies; a production control plane takes
only the reads above.

## Not here

- The indexes the findings need are not built by this; they are the directory's migration, with its own checkpoint.
- Step 3e's drain and the lake's machinery are not in the plan test's scenario. They are added when each
  switch's watch is first used in anger.
