---
status: building
layer: plan
description: Where a directory object's export goes, one set of destinations per jurisdiction, and the runbook for giving a jurisdiction its own.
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
   environment, as for a `global` tenant (D-78).

To withdraw a jurisdiction's destinations, remove its binding and secrets. Its objects stop exporting and
deleting at their next alarm; the exports already written stay in the bucket, and are deleted by hand
when no longer wanted.
