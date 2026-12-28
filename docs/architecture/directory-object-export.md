---
status: building
layer: plan
description: Where a directory object's export goes, one set of destinations per jurisdiction, the runbook for giving a jurisdiction its own, and the runbook for restoring one tenant's object from its export.
---

# A directory object's export, and a destination per jurisdiction

> **Target architecture — this document describes one part of the target.** Whether each part of the
> directory's recovery is decided, and how much of it is built, is in
> [target §10](../target-architecture.md#10-the-platforms-own-data-at-scale).

Each directory object (the registry, and one per tenant, K-68) exports itself from its own alarm when
it has changed, at most once an interval, behind `DIRECTORY_OBJECT_EXPORT`
([D-78](../decisions/D-078-a-directory-object-recovers-by-point-in-time-restore-and-an-incremental-export-not-a-daily-whole-copy.md),
`packages/adapter-cloudflare/src/directory-object-export.ts`). An export goes to a copy in the account
and, where one is configured, a copy outside it. It counts as done only once every destination it has
took it.

## One set of destinations per jurisdiction

The owner decided on 2026-12-08 that the copy outside the account is R2 in a second Cloudflare account,
**one per jurisdiction** once the first jurisdiction opens. A tenant placed in a jurisdiction (K-36) has
its directory object in that jurisdiction, so its export may not leave it either.

| Object | Copy in the account | Copy outside the account |
|---|---|---|
| The registry, and a `global` tenant | `DIRECTORY_BACKUPS` | `DIRECTORY_OBJECT_EXPORT_OUTSIDE_*` |
| An `eu` tenant | `DIRECTORY_BACKUPS_EU` | `DIRECTORY_OBJECT_EXPORT_OUTSIDE_EU_*` |
| A `us` tenant | `DIRECTORY_BACKUPS_US` | `DIRECTORY_OBJECT_EXPORT_OUTSIDE_US_*` |

Each `…OUTSIDE…_*` is four settings: `URL`, `REGION` (`auto` when unset), `KEY_ID` and `SECRET`, the
last two a key that may only write. An outside copy is configured only when its URL and both credentials
are set.

The rules the code holds (`exportDestinationOf`, tested in
`packages/adapter-cloudflare/test/directory-object-export.test.ts`):

- **A jurisdiction's tenant is exported only to its own jurisdiction's destinations.** Never to
  `DIRECTORY_BACKUPS`, and never to `global`'s outside copy, which are not placed in it.
- **A jurisdiction without its bucket bound is not exported.** A write to such an object does not arm its
  alarm, and an export already armed records `not exported: no destination is configured for jurisdiction
  …` and arms nothing. Until a bucket is bound, the daily directory copy is what covers that tenant.
- **Its outside copy is its own or none.** With the bucket bound and no outside settings of its own, the
  export is written to the bucket and the state row says `no copy outside the account is configured for
  jurisdiction …`. `global`'s outside settings are never borrowed.
- **Expiry and restore read the same bucket.** An object deletes its replaced exports from the bucket it
  wrote them to (35 days after a newer one replaced them, D-78), and a restore of a jurisdiction's tenant
  lists and reads that jurisdiction's bucket only (`directoryObjectExportReaderOf`).
- The switch is one for all: no jurisdiction exports while `DIRECTORY_OBJECT_EXPORT` is off or
  `DIRECTORY_BACKUPS` is unbound.

No environment binds `DIRECTORY_BACKUPS_EU` or `DIRECTORY_BACKUPS_US`, and none sets a jurisdiction's
outside settings, so today no tenant in a jurisdiction is exported.

**What this does not do yet.** The split opens every tenant's directory object as `global`: the mirror,
the backfill, the comparison and the staff doors (rewind, the export list, restore) all address it there
(`tenantDirectoryStub(…, 'global')`). So no tenant object is bound in a jurisdiction today, and the
destinations above take effect for a tenant only once the split places its object in its jurisdiction
(K-68). The staff doors then need the tenant's jurisdiction too: the object refuses an owner asked in the
wrong one (`assertOwner`), so they cannot reach it by accident.

## Runbook: giving a jurisdiction its destinations

A person's step, for the environment the jurisdiction opens in. It creates buckets and credentials and
changes a deployment, so it is never run by an agent. Each step can be undone by removing what it added.

1. **Create the bucket in the account, in the jurisdiction.** For `eu`, an R2 bucket created with the
   `eu` jurisdiction (`wrangler r2 bucket create <name> --jurisdiction eu`). For `us`, the placement the
   owner names for it: R2's jurisdictions are `eu` and `fedramp`, and a location hint is not a residency
   guarantee, so this is the owner's choice, made when `us` opens.
2. **Bind it to the control plane** as `DIRECTORY_BACKUPS_EU` (or `_US`) in the deployment's bindings,
   with the binding's `jurisdiction` set to match the bucket's. Deploy. From then on, the next write to
   each tenant object in that jurisdiction arms its export.
3. **Create the copy outside the account**: an R2 bucket in the second Cloudflare account, in the same
   jurisdiction, and an API token for it that may only write objects. Set the four
   `DIRECTORY_OBJECT_EXPORT_OUTSIDE_EU_*` (or `_US_*`) values as secrets of the control plane. Without
   them, exports in the jurisdiction are kept in the account only, and say so.
4. **Check one tenant**, once the split places tenant objects in the jurisdiction (above). After a write
   to it and an interval, its export is listed under `directory-objects/tenant/<jurisdiction>/<tenant>/`
   in the jurisdiction's bucket and in the outside copy, and nothing for it is under the same prefix in
   `DIRECTORY_BACKUPS`. The object's state row (`_substrat_directory_export`) has `outside = 1` and no
   `last_error`; a `last_error` naming the jurisdiction means step 2 or 3 is not in place.
5. **Restore drill.** A restore of one tenant in the jurisdiction from its export, in the test
   environment, by the runbook below.

To withdraw a jurisdiction's destinations, remove its binding and secrets. Its objects stop exporting and
deleting at their next alarm; the exports already written stay in the bucket, and are deleted by hand
when no longer wanted.

## Runbook: restoring one tenant's object from its export

A person's step, for when a rewind (point-in-time restore, the first tool) cannot help: the object is gone
or empty, or the point is further back than the 30 days a rewind reaches. Every call is staff only and is
audited in the directory's admin log before it acts (`directory-object-restore.ts`).

1. **Flip the tenant's cut-over off and let it drain.** `POST /api/directory-split/cutover/:tenantId` with
   `{"to": "off"}`. A restore is refused, with or without `force`, until `GET /api/directory-split/cutover`
   shows the tenant `off`: while it is `on` or `draining`, the object numbers writes the directory has not
   applied yet, and a restore would lose them.
2. **Pick the export.** `GET /api/directory-split/objects/:tenantId/exports` lists the tenant's exports,
   newest first. An export is what the object held when it was taken, at most a day old at the export's
   cadence.
3. **Restore it.** `POST /api/directory-split/objects/:tenantId/restore` with `{"key": "<the export's
   key>"}`, and `"force": true` if the object still holds rows (it is emptied first, in the same
   transaction). The answer names the rows loaded, the new epoch, `undo`: the bookmark of the storage
   just before, which a forced rewind to it undoes, and `refill`: whether the backfill was asked to send
   what the directory wrote since the export.
4. **The answer is not the end.** The object now holds what the export held and nothing written since. The
   restore asks the backfill to fill the tenant again from the directory, on the directory's alarm, a second
   or so later. Only the backfill does that, and the answer's `refill` says whether it will:
   - `"asked": true` names the `tables` it sends again: the ones `DIRECTORY_BACKFILL` names that the
     mirror copies. A table outside them stays as the export held it.
   - `"asked": false` says why, and the object stays at the export until a person acts. With
     `DIRECTORY_BACKFILL` or `DIRECTORY_MIRROR` off, turn it on (a deploy) and restore the same export
     again with `force`. With the mirror stopped by staff, the refill is recorded and waits: resume the
     mirror (`POST /api/directory-split/mirror` with `{"to": "resume"}`), and the backfill fills the
     tenant from the directory's alarm a second or so later.

   The restore is complete when both hold:
   - `GET /api/directory-split/backfill` shows the run back at `done`, with the tenant (`tenant:<id>` in
     `backfill.owners`) filled in the current run and no failure;
   - the next comparison, `GET /api/directory-split/verify`, shows the tenant verified. The restore forgets
     the tenant's last comparison, so this is a fresh one.
5. **What the comparison may still show.** A row the directory deleted after the export is removed by the
   refill, whose pages name the key ranges they read whole, so the object drops a key the directory no
   longer holds there. In a family the tenant writes first while cut over, it is not: there the object is
   the truth, and such a row is reported as extra. Remove it by hand, or restore an export taken after the
   delete.

**If the directory stopped between the restore and the refill.** The restore loads the export in the
tenant's object and only then asks the directory's backfill for the refill. The two are separate objects,
so a crash or a redeploy between them leaves the object restored and the backfill unaware: the backfill
stays `done`, nothing is sent, and the tenant stays short of everything written since the export. Only the
comparison shows it, as the tenant differing. The way out is to restore again: the same export, with
`force`, which asks for the refill again. Then continue at step 4.

**After the cut-over, an export restore loses what was written since the export.** Steps 1 and 4 work
only because the one directory still holds every tenant's rows and can send them again. Once a tenant's
object is its record and the directory no longer holds a copy (K-68 step 3f), there is nothing to refill
from: an export restore brings the tenant back to the export, and every write after it is gone. That is the
limit D-78 accepts by making a rewind the first tool and the export the one for what a rewind cannot reach.

### A rewind names a bookmark, not a time

Cloudflare gives a bookmark for a time only "approximately", in no stated direction, and nothing reads back
the time a bookmark stands for. What holds is the order: bookmarks compare as strings, earlier before later.
So the rewind is held for a time, and the bookmarks read takes one instead:
`GET /api/directory-split/objects/:object/bookmarks?at=<ISO time>` restores nothing and answers, beside
`recorded` and `current`, `forTime`: the bookmark Cloudflare gives for that time and `earlierThanRecorded`,
the bookmarks the object recorded at or before the time that it sorts before. A bookmark in that list lies
later than the answer, so the answer also discards what was written between them. Compare the answer with
the `current` bookmarks read before and after the time, then rewind to the bookmark meant, with `force`
where it is not one the object recorded in the last 24 hours. The rewind's answer carries `recordedAt`, the
time the object recorded the bookmark, or null for any bookmark it did not record.

### A forced rewind of a tenant that is cut over

A rewind (`POST /api/directory-split/objects/:tenantId/rewind`) refuses a tenant whose cut-over is not
`off` unless it is forced. Flip it off first, as in step 1, whenever there is time to: a rewind of a tenant
that is `off` loses nothing the refill cannot send again. Forced while the tenant is `on`, the rewind takes
the object's whole storage back to the point, the split's bookkeeping included, and then asks for the same
refill a restore does, and its answer carries the same `refill` (step 4 says how to read it):

- **Refilled:** every row the directory holds for the tenant, sent again by the backfill. That covers the
  object's own first writes that the directory had already applied before the rewind, since the directory
  holds its copy of them.
- **Not refilled, and lost:** the writes the object had made first and the directory had not yet applied
  (its owed ledger). The rewind takes them out of the object, and the directory never had them, unless
  the point is late enough to still hold them. The answer counts them as `owedLost`, and the control
  plane logs the count.
- **Not refilled:** a row the directory deleted since the point. It comes back in the object and is
  reported as extra, as after a restore.
- **Writes after the rewind are not lost to the ledger going back.** The rewind takes the object's ledger
  back to the point, below what the directory applied, and the directory skips every owed write numbered
  at or below that. So the directory numbers each first write above the higher of what it applied and the
  number the object's ledger had reached when the rewind was armed. While the rewind is asked, the
  tenant's first writes are held, and refused with "try again". The instance that took the rewind refuses
  any first write until it restarts. A write is refused or numbered high enough, never skipped. A rewind
  that finds first writes still running for five seconds is refused, to be asked again.
- **A rewind whose answer is lost** (the call fails with anything but a refusal) may still have been
  armed, and then no `owedLost` count comes back. Nothing is skipped either way. When the rewind's hold
  ends, the directory drops any answer about owed writes that it read before then and had not yet applied.
  The rewound instance answers no such read. After a lost answer, the hold
  stays until the object has restarted or has finished the call, for up to 30 seconds. The refill is then
  asked as after an answered rewind, unless the object says it never armed. Treat the rewind as done and
  check it as in step 4. The writes it owed are lost uncounted, and the error is the answer.

Flip the tenant off before any rewind you can plan anyway: the writes it still owes are lost only while it
is `on`.
