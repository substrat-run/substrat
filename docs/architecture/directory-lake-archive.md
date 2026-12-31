---
status: building
layer: plan
description: The admin log's whole archive in the lake, sealed per owner; how a directory proves the archive holds every admin row; and the runbook for switching it on, which is a person's step.
---

# The admin log's whole archive in the lake

> **Target architecture — this document describes one part of the target.** Whether each part of the
> directory's move to the lake is decided, and how much of it is built, is in
> [target §10](../target-architecture.md#10-the-platforms-own-data-at-scale).

The directory ships its admin log to the lake (K-70,
[the record](../decisions/K-070-data-that-grows-with-tenants-times-time-leaves-the-sqlite-objects-each-object-keeps-a-bounded-recent-window.md)).
What leaves is a projection: an admin row's `before` and `after` keep only the fields each action names,
because the rest can carry names, external ids and typed text that no erasure reaches once it is in a
lake file (#3481). So the lake's copy is not the record, and the owner decided on 2026-12-08 that the
directory keeps every admin row until the lake holds a whole archive of it.

This is that archive, the proof it is whole, and the window that may follow it. The archive deletes
nothing from the directory. The window does, behind switches that are off in every environment. The
owner decided on 2026-12-21: the directory keeps 13 months of the admin log, the archive is kept 7
years, and the archive is verified before anything is pruned.

## What the archive is

With the control plane's `DIRECTORY_LAKE_ADMIN_ARCHIVE=on`, each admin row the pass ships carries,
beside its projection, the whole source row sealed under its owner's archive key (`_archive`,
`packages/kernel/src/directory-lake-archive.ts`):

- **One key per owner.** A tenant's rows (`tenant:<id>`) under its own key, the rows that name no
  tenant under the platform's. The keys live in the directory (`_substrat_admin_archive_keys`), wrapped
  by the host's `SecretBox`, the same box the per-subject erasure keys use (#37).
- **Shredded per owner.** `HostAdmin.shredAdminArchive` destroys one owner's key and keeps a tombstone,
  audited in both logs: every archived row of that owner, in every lake file that holds it, is
  unreadable for good, and no later row is sealed readable.
- **As long as the tenant.** The owner decided on 2026-12-17 that a tenant's archive lives as long as
  the tenant. `reapTenant`, the irreversible last step of a tenant's deletion, destroys the tenant's
  key in the same transaction and keeps the tombstone. The platform's key is shredded by no path.
- **Never shipped half.** A batch the host cannot seal ships nothing and stays queued.

## How the directory knows the archive is whole

Turning the archive on seals what the pass ships from then on. The rows the directory held before went
to the lake as projections, so the archive has a record of its own, beside the capture's
(`_substrat_directory_archive`), and a walk of its own:

| | The capture's backfill | The archive's backfill |
|---|---|---|
| Walks | the rows written before the data set's capture began | the admin rows written before the archive began |
| Ships | each row's projection | each row's projection, and the whole row sealed under its owner's key |
| Mark | `_substrat_directory_capture` | `_substrat_directory_archive` |
| Receipt | one `backfillDirectoryLake` admin row a page | one `backfillAdminArchive` admin row a page |

The archive's record follows the switches, in the same transaction as the capture's
(`setDirectoryLakeCapture`):

- It exists only while the archive is on **and** the admin log captures. With either off, the rows
  written meanwhile reach the lake without their sealed copy, or not at all, so the record is dropped.
- Switched on again, it starts again: `backfillUntil` is the admin log's last row at that moment, and
  the walk begins at row 0.
- A reconcile that does not mention the archive leaves its record as it is.

The admin log's prune verdict (`directoryLakePruneVerdict`, read by the prune itself and by the census)
then refuses `not-archived` until the archive's walk has reached its end (`archivedAt`). The data sets
other than the admin log are untouched.

**What the walk cannot see, and what proves it.** The walk's end says every admin row was shipped
sealed. It cannot say the lake committed each sealed version, or that it opens. So the admin log is
proved to the row, by the census and by the prune itself (`verifyAdminArchive`,
`packages/kernel/src/directory-lake-archive.ts`): the directory hands each row older than the cut whole
(`directoryLakeCensus` with `{ whole: true }`), the lake is asked for every version of its key, and the
row is proven only when one version carries `_archive` under the row's own owner and that cell, opened
with the directory's key (`HostAdmin.openAdminArchive`, recorded in the access log), is the directory's
row. Anything else keeps the row, with why:

| Reason | What it means |
|---|---|
| `missing` | the lake holds no version of the key |
| `no-archive` | the lake holds the key, but only as its projection |
| `shredded` | every archived version says the owner's key was shredded before it shipped |
| `unopenable` | no sealed version opens with the directory's keys: shredded since, or another directory's |
| `differs` | a sealed version opens, and it is not the directory's row |
| `no-whole` | the directory handed the row without its whole copy (a directory on older code) |

## Runbook: switching the archive on

**This is a person's step, in production, and has not been run anywhere.** It copies admin rows,
sealed, into the lake. It deletes nothing from the directory, and every step can be stopped and
resumed. It cannot be rehearsed in TEST, which has no directory lake (below), so the test suites are
what hold it before production.

**Every command names its environment.** The script's defaults are PROD's, so a command written
without `--file` and `--cp` runs against PROD. Below, `<env>` stands for one of:

| Environment | `<env>` |
|---|---|
| PROD | `--file secrets/platform.prod.env --cp https://console.substrat.net` |

1. **Preconditions.** The control plane binds the directory lake stream, and `admin_log` captures (it
   is in the capture default). Its own capture backfill has finished:
   `node scripts/directory-lake-backfill.mjs <env> --dataset admin_log` prints `(backfilled at …)` on
   the `admin_log` line. `(not backfilled)` or `(not capturing)` means stop here. The census says the
   same: `GET /api/directory-lake/census?dataset=admin_log` answers a non-null `verdict.backfilledAt`.
2. **Switch it on.** Set `DIRECTORY_LAKE_ADMIN_ARCHIVE=on` on the control plane through a reviewed
   change and deploy. The next pass records the archive (a `setDirectoryLakeCapture` admin row with
   `archive: enabled`) and ships every admin row from then on with its sealed copy.
   - If the pass logs a refusal to seal, the host's `SecretBox` has no key: the admin rows stay queued,
     nothing ships. Switch it off again and fix the box first.
3. **Dry run of the walk.** `node scripts/directory-lake-backfill.mjs <env> --archive`. It reports how
   many admin rows the walk would ship and the span of their times. A `409` saying the archive is off
   means step 2's pass has not run yet.
4. **The walk.** `node scripts/directory-lake-backfill.mjs <env> --archive --apply`. It resumes where
   the directory says the last page ended, so an interrupted run is finished by running it again. Each
   page leaves a `backfillAdminArchive` admin row, naming the archive record it was read against. A
   page read before the archive went off and on again is refused rather than recorded against the new
   record, whose walk starts over.
5. **Check.** `GET /api/directory-lake/census?dataset=admin_log` (staff). Its `verdict.archivedAt` is set
   and `verdict.refused` is no longer `not-archived`.
6. **Prove the rows.** Walk the same census from `after=0` until `done`, at the cut you mean to prune
   to (`node scripts/directory-lake-census.mjs <env> --dataset admin_log`, with `--before` for another
   cut than the window's). For the admin log each page opens every row's sealed copy and compares it with the directory's
   row, so a page proves its rows when both `missing` and `unarchived` are empty. Any entry in either
   means stop and find out why: the prune would keep those rows anyway, but the archive is not what it
   should be.

**To stop.** Set the switch back to `off` (or unset it). The next pass drops the archive record; rows
already in the lake keep their sealed copies, which only the directory's keys open. Switching it on
again starts a new walk from row 0.

**Not part of this runbook.** A tenant's archive is shredded by its reap, and by nothing else; there is
no staff route to `shredAdminArchive` yet.

## The admin log's window

Once the archive is whole, the directory may keep only a window of the admin log, the rest being in
the lake: its projection for every reader, and its whole row sealed for whoever holds the key. The window
is required configuration: unset keeps every row. The owner decided on 2026-12-21 that it is **13
months** (replacing the 35 days of 2026-12-17), set as `DIRECTORY_LAKE_ADMIN_WINDOW_DAYS=397`, the longest
13 calendar months can be, so no row younger than 13 months is ever taken. The switch is unset in every
environment, and with it unset nothing of the admin log is pruned, whatever else is switched on.

**When it first takes anything.** Production's oldest admin row is from July 2026 (a read-only census on
2026-12-21 found none before 2026-07-01), so a 13-month window deletes nothing there before August 2027.
TEST's directory begins on 2026-12-05.

The prune takes the admin log only when every one of these holds, and the pass logs the first that
does not (`prunableDirectoryDatasets`):

1. `DIRECTORY_LAKE_PRUNE` names `admin_log`. `all` does not count: the switch is set after the census.
2. `DIRECTORY_LAKE_ADMIN_ARCHIVE=on`.
3. `DIRECTORY_LAKE_ADMIN_WINDOW_DAYS` is a whole number of days, at least 35 (the window every other
   data set keeps) and at most 3650. There is no default.
4. `DIRECTORY_LAKE_READS` is `on` for `admin_log`, so a staff read of its history turns to the lake for
   the rows the prune takes. Without a window the admin log's reads stay `compare` under `on`, as
   before.
5. **No decision reads the admin log as its own record** (`ADMIN_LOG_RECORD_READERS`). The list is
   empty: no decision asks for the newest row of an action, or walks every row, with no `since` the
   window would keep. The check stays, for the next decision that would. Eight have left it. Seven have
   a record of their own that no window prunes, written in the same unit as their admin row:

   - whether a fleet walk admitted the signed-only down channel, read from `_substrat_wire_down_channel`;
   - an outside connector release's upload and live approval, from `outside_connector_releases`;
   - whether a reaped scope was ever let into the studio, from `scope_studio_admissions`, whose record
     goes with the scope's row;
   - a store driver's deploy attestations and good rollouts, from `store_driver_attestations` and
     `store_driver_good_rollouts`;
   - the passes of the last confirming fleet walk, from `wire_walk_passes`, which keeps only the passes
     since the newest one the judgement stops at;
   - the row before each provision receipt, from `pass_receipt_priors`, taken when the receipt is
     written from each scope's newest receipt or switch (`scope_reconcile_marks`) and kept as long as the
     log keeps the receipt;
   - who switched a module's system or peer authority off, why and when, in the scope's status read
     (`lastSwitchedOffBy`), from the system and peer switch records, which already held the actor, the
     reason and the time, so this one needed no migration.

   The eighth, the copy-ledger backfill (`POST /scope-copies/backfill`, #1722), is retired rather than
   moved. It found, from each scope's provisioning, binding and serving rows, the scripts a scope lived
   in before the copy ledger existed, once per environment; every move since records its own copies. Its
   route and its walk are removed. What it left in production is under the window's runbook below.

   Each record but the switch records is caught up from its admin rows in the unit that writes each row
   (the kernel's `adminRecordCatchUpsOf` names the actions a record follows), on every start of the
   directory and after a restore.

Then the kernel's verdict decides, as for every data set. It deletes nothing unless the admin log
captures, its capture backfill and the **archive's** backfill have both ended (`not-archived`
otherwise), and none of its rows older than the cut is still queued. The cut is
`DIRECTORY_LAKE_ADMIN_WINDOW_DAYS` before now. The history reads and the census's default cut use the
same window, because the worker hands the pass and the API the same windows.

**Verified before it is pruned** (the owner, 2026-12-21). The verdict is not enough for the admin log:
the pass proves each row first, the way the census does above, and the kernel deletes only the rowids it
was handed as proven (`pruneDirectoryLakeWindow`'s `verified`; without the list it refuses
`not-verified`). Each page is at most 200 rows, one lake query, and a row that does not prove out is kept
and counted in the pass's report (`archiveVerify`) without holding back the rows after it. Each pass
resumes where the last one stopped (`_substrat_directory_prune_cursor`, moved in the same transaction as
the page's prune) and wraps to the first row when the walk reaches the end, so rows that can never prove
out (a reaped tenant's, whose key is shredded) cost a reading once a walk rather than every pass's budget. The rows of an auth server's rewind that is not ended or refused are kept whatever their age, since the platform's doors read them (`ADMIN_ROW_MAY_GO`); the rows of an ended or a refused one go as any other, the end last. The pass reads
the lake through the control plane's query engine, so a control plane without one prunes no admin row.

What a read of a pruned admin row returns is its **projection**: `before` and `after` without the
fields #3481 drops. The whole row is in the sealed archive, and staff open it one row at a time:
`GET /api/directory-lake/admin-archive/<id>` reads every version the lake holds of the row's key, takes the
newest (by `captured_at`, then `seq`, as every directory lake read does) and opens that version's `_archive`
only, so an older sealed copy never answers for a later version. It answers `opened` with the whole row
beside the projection, or the projection alone with why, in the census's words (`missing`, `no-archive`,
`shredded`, `unopenable`, `differs`). The lake read and the opening each leave an access row; it writes
nothing else, and it is staff's alone.

## Runbook: the window

**A person's step, in production, never run so far.** It deletes admin rows from the directory.
They stay in the lake, but a deletion cannot be undone from the directory's side. It cannot be rehearsed
in TEST, which has no directory lake (below), so the test suites are what hold it before production. Run it
only after the archive runbook above has ended.

**Before it: the copy-ledger backfill has walked the whole log where it runs.** The window
takes the rows it read. Its route is gone from the release that retired it, so an environment where it
has not run takes it from a release before that one.

- **Production:** it walked the whole log on 2026-12-17 and recorded 29 copies. Three more, each in an old
  version script, could not be recorded: the script answered the read of its store with a web page, so
  nothing said whether the copy was still there. The log had already named those scripts, so its rows
  add nothing for them. No ledger names the three, so a reap or an erasure of their scopes does not reach
  them, as before the run. The script names are in the run's `scope.copy-backfill` ops records (kept 90
  days) and in the admin rows.
- **TEST:** it walked the whole log on 2026-12-18 and had nothing to record: that directory begins on
  2026-12-05, after the copy ledger did. The 120 rows it could not place name scopes since deleted.

1. **The list of readers is empty.** Until `ADMIN_LOG_RECORD_READERS` is, the pass logs
   `not pruning admin_log: decisions still read it as their own record` and the steps below change
   nothing. Do not start them.
2. **The length is 13 months, `397` days** (the owner, 2026-12-21). A different length is the owner's
   decision again.
3. **Census, with that length.** `GET /api/directory-lake/census?dataset=admin_log&before=<now − 397 days>`,
   walked from `after=0` until `done`. Every page must have `missing: []` and `unarchived: []`, and
   `verdict.refused` must be null. An entry in either means the lake does not hold, whole, rows the prune
   would delete: stop and find out why.
4. **The lake's query engine** is configured on the control plane (`LAKE_BUCKET` and the read-only query
   credential): the pass reads the sealed copies through it, and without it prunes no admin row.
5. **Switch the reads.** `DIRECTORY_LAKE_READS` with `admin_log:on` (in the list form, beside whatever
   it already names). Deploy and read `GET /admin-log` across the cut: older rows come from the lake.
6. **Switch the window.** Set `DIRECTORY_LAKE_ADMIN_WINDOW_DAYS=<days>`, and add `admin_log` by name to
   `DIRECTORY_LAKE_PRUNE`, in one reviewed change. Deploy. The next pass logs either a refusal or
   `pruned.admin_log` with a count. Each pass deletes at most a pass's batches, oldest first, each with a
   `pruneDirectoryLake` admin row.
7. **Watch** the first passes' `pruned.admin_log`, and the console's admin log, for a day.

**Hard rule: after the first admin row is pruned, the window's settings are never unset.** A history read
learns of the window only from the prune's settings: the control plane hands it the window only while
`admin_log` passes every condition above (`directoryLakePruneOf`). Once any of them stops holding,
whether `DIRECTORY_LAKE_ADMIN_WINDOW_DAYS` is unset, `admin_log` leaves `DIRECTORY_LAKE_PRUNE`, the
admin log's reads leave `on`, the archive is switched off or the retention no longer covers the window,
the read believes the directory still holds every row. The console's admin log, the dashboard's audit
page and the tenant export then answer without the pruned rows, and say nothing. The page's `notRead`
covers only a window it is told of. The rule holds from the first `pruned.admin_log`.

**To stop.** Today there is no stop that keeps the reads whole. Taking `admin_log` off
`DIRECTORY_LAKE_PRUNE`, or unsetting `DIRECTORY_LAKE_ADMIN_WINDOW_DAYS`, ends the prune and, by the rule
above, hides every row it already took. Before the first prune either is safe. After it, a stop is a
code change first: the window has to stop depending on the prune's settings (below). Rows already pruned
are not brought back: they are in the lake, as their projection and, sealed, whole.

**The final state: the window is a fact of the build, not a setting.** A window that has pruned anything
is a fact about the directory's contents, so it must not be something a setting can take away. In the
final state its length is fixed in the code a release ships, read by every history read and the export
whether or not a pass prunes, and a release that shortens it or removes it is refused (the directory
keeps the oldest cut it has made, and no read starts later than that cut). Stopping the prune is then
only stopping the pass; the reads keep turning to the lake for everything before the cut. Not built:
it needs a stored cut in the directory, which is a checkpoint.

**TEST has no directory lake.** The directory lake's stream is a deploy-only binding that TEST does not
hold, and the lake's query engine is production's alone, so in TEST the pass ships, archives and prunes
nothing of the directory, whatever these switches say. Everything above is held by the kernel's and the
control plane's suites and by the directory lake contract suite on both adapters (SQLite and workerd).

## Kept 7 years

The owner decided on 2026-12-21 that the archive is kept 7 years. **Not built.** Today each owner has one
archive key for every row it ever sealed, so the only way to make old rows unreadable is to shred the
owner's key, which takes its newer rows too. The proposed shape: one key per owner and calendar year
(`tenant:<id>@2027`), and a pass that shreds a year's key once the year is 7 years old, keeping its
tombstone. The rows sealed before that change stay under today's key, which then counts as the year it
stopped sealing. Nothing in the archive can be 7 years old before 2033, so this does not hold back the
window; it does need to be built before then.

## Before a window prune is switched on: the lake's retention is declared

The K-70 window prunes of the audit and ledger logs (the admin log, the access log, ops failures, sweep runs and
the other data sets `DIRECTORY_LAKE_PRUNE` can name) delete rows from the directory that the lake then holds alone,
and a directory copy taken after one lacks them (`directory-copy-reference.ts`). So each is refused unless
`DIRECTORY_LAKE_RETENTION_DAYS` says what the lake keeps: `none` (nothing in it expires, the stated policy), or a
whole number of days at least the data set's window plus 30 (the admin log's own window, 397 days as chosen, for the
admin log). Unset is refused with its reason in the pass's log; a value that is neither `none` nor a whole number is
refused too and is never read as `none`.

**Outside this guard: the two storage-sample prunes** (a tenant's alarm, `STORAGE_PRUNE_ON_WAKE`, and the pass's
own prune past retention). They delete samples of storage use, not an audit record, and they are not window
prunes: they delete past retention as before, and only where a lake is bound do they also wait for the lake to hold
the samples. What each does depends on the data set's capture record, not on whether a lake is bound: a data set
with none is `not-capturing`, so the alarm's prune refuses and deletes nothing and the pass's prune deletes what is past
retention; a data set that does capture keeps its record when the binding is removed, and then both wait for the
verdict (`not-backfilled`, `not-archived`, `queued-before-window`), the pass keeping a table whose verdict refuses.
Neither is routed through this declaration.

It is a **declaration, not a fact.** The code cannot read the bucket's lifecycle rules (the R2 binding exposes none),
so a rule set by hand on the bucket is invisible to it. Before a window prune is switched on, a person reads the
bucket's lifecycle rules in the Cloudflare dashboard, confirms none expires the lake's objects (or notes the days),
and only then declares it. The variable is set in no environment today; turning a prune on is the owner's decision.
