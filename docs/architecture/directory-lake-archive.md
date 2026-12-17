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

This is that archive, and the proof it is whole. Nothing here deletes or moves a row out of the
directory. A window on the admin log is a later switch, and the owner's choice.

## What the archive is

With the control plane's `DIRECTORY_LAKE_ADMIN_ARCHIVE=on`, each admin row the pass ships carries,
beside its projection, the whole source row sealed under its owner's archive key (`_archive`,
`packages/kernel/src/directory-lake-archive.ts`):

- **One key per owner.** A tenant's rows (`tenant:<id>`) under its own key, the rows that name no
  tenant under the platform's. The keys live in the directory (`_substrat_admin_archive_keys`), wrapped
  by the host's `SecretBox`, the same box the per-subject erasure keys use (#37).
- **Shredded per owner.** `HostAdmin.shredAdminArchive` destroys one owner's key and keeps a tombstone,
  audited in both logs: every archived row of that owner, in every lake file that holds it, is
  unreadable for good, and no later row is sealed readable. Nothing calls it on its own.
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

**What the directory cannot see.** The census asks the lake whether it holds each key a prune would
delete. It does not yet ask whether the version the lake holds carries `_archive`. A lake that
committed the projection of a row and not its sealed version would pass. That check is on the target
row's Missing list.

## Runbook: switching the archive on

**This is a person's step, in each environment, and has not been run anywhere.** It copies admin rows,
sealed, into the lake. It deletes nothing from the directory, and every step can be stopped and
resumed. Run it in TEST first and read the result before PROD.

**Every command names its environment.** The script's defaults are PROD's, so a command written
without `--file` and `--cp` runs against PROD. Below, `<env>` stands for one of:

| Environment | `<env>` |
|---|---|
| TEST | `--file secrets/platform.test.env --cp https://console-test.substrat.net` |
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
6. **Open one row.** Before relying on the archive, open one sealed row from the lake with the
   directory's key and compare it with the directory's own row. There is no staff read for that yet; it
   is on the Missing list, and until it exists this check is done by hand.

**To stop.** Set the switch back to `off` (or unset it). The next pass drops the archive record; rows
already in the lake keep their sealed copies, which only the directory's keys open. Switching it on
again starts a new walk from row 0.

**Not part of this runbook.** Shredding an owner's archive, and any window that deletes admin rows from
the directory. Both are decisions for the owner, and neither has a switch yet.
