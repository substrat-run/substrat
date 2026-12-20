---
id: D-100
date: 2026-12-12
layer: plan
title: "The platform hands a store driver a settings document for one of its namespaces through two reserved operations, a team's owner or admin sets it for a store of their scope, and an app's catalog gets no administration"
status: accepted
aliases: []
amends: ["D-63", "D-65", "D-69", "D-71"]
tracking: ["#2500"]
---

# D-100 — The platform hands a store driver a settings document for one of its namespaces through two reserved operations, a team's owner or admin sets it for a store of their scope, and an app's catalog gets no administration

> **Decided by the owner on 2026-12-12**: a store driver's administrative
> settings are set by the control plane through a platform path, and a driver's catalog of caller
> operations gets no administration operation. The first need is a search index in a store driver
> (K-57), which must be told from which revision of the store to index and how much it may hold.
> The owner settled its open questions the same day: settings travel with the store's data. The shape
> below (the operation names, what they take and answer, the limits, the roles) was this record's
> proposal, ratified with it. On `main` are the two operations (the contracts, both store entries and
> the kernel's platform caller), the approval's settings fact, the canary's settings cycle, the
> restore's drop rule, the control plane's three routes and their admin row, and the dashboard's key,
> its Store settings section and its restore warning. Not built: a local run's path (no dev command
> sends either operation), and what this record leaves to later records, an app's default document
> and a JSON Schema per namespace. What is built is in
> [target-architecture.md](../target-architecture.md) §2, and only there.

**The platform, and only the platform, hands a store driver a settings document for one of its
namespaces.** A *namespace* is a name a driver release gives one group of its settings, such as the
start and the cap of a search index. A *settings document* is the JSON text the platform sends for one
namespace of one store object, which the driver keeps and acts on. Two reserved operations carry it,
`substrat.read-settings` and `substrat.write-settings`. They join `RESERVED_STORE_OPERATIONS`, so the
store entry admits them only with audience `platform` and the actor line `platform` (K-67), only
platform code sends them (the control plane, and a host through its own platform caller), and an app's
stub refuses them as it refuses every `substrat.*` name. **A driver's catalog takes no administration
operation.** What an app can change in its store is what the catalog offers, and settings are not in
it.

| Operation | Input | Answer |
| --- | --- | --- |
| `substrat.read-settings` | `{ namespace }` | `{ document, revision, status? }`; `document` and `revision` are `null` when the object holds none |
| `substrat.write-settings` | `{ namespace, document, ifRevision }`; `document: null` removes it, and `ifRevision: null` is a first write | `{ revision, changed }` |

| Refusal | Status and code | When |
| --- | --- | --- |
| The object is fenced | 410 `store_fenced`, from the entry | A write on an object a deletion has fenced (D-71), before the driver is reached, whatever the document |
| The driver does not take the namespace | 404 `settings_unknown` | A read or a write of a namespace its release does not take |
| Another write came first | 409 `settings_conflict`, with the current `revision` | `ifRevision` is not the stored revision, and the document is not the stored one |
| The driver will not take the document | 422 `settings_refused`, with a sentence for the team | The content is not valid for the namespace |

The driver judges a write in that order: the namespace, then a document byte for byte the stored one,
then `ifRevision`, then the content. Its refusals are store refusals: the platform's caller
(`callReservedStoreOperation`) passes a code that does not start with `substrat.` through as the
store's error at the store's status, and only a malformed answer or a `substrat.*` code becomes a 502.

- **The document is a string: the text of a JSON object.** The request carries it as a JSON string, so
  what the driver stores is exactly the text the platform sent, and the digest is over that text's
  UTF-8 bytes. The platform accepts a document only when it is well-formed UTF-8 with no byte order
  mark, parses as JSON whose top level is an object, names no key twice in any object, nests no deeper
  than 32 levels, and is at most 16 KiB (this record's own rules). The driver judges the content and
  refuses what it will not take, with a sentence the platform shows the team as it is. A namespace with
  no document is the driver's default, which the driver documents; for an index, the default is off.
- **The revision is the sha256 of the document's bytes,** in lowercase hex, and `null` when none is
  stored. The platform computes it from what it sent and refuses an answer naming another (502, a
  driver that broke the contract), so a driver cannot store one document and report another.
- **A write is a compare-and-set, and its idempotency rests on the digest alone.** Every send, a
  resend of the same write included, is a new envelope whose nonce is spent once (K-59), so the
  envelope makes nothing idempotent. `ifRevision` is the revision the writer read, `null` for a first
  write. A write whose document is byte for byte the stored one answers `changed: false` and that
  revision whatever `ifRevision` named, so a write whose answer was lost can be sent again; removing a
  document that is not there answers `changed: false` and `revision: null`. A resend after another
  write came between finds neither its document nor its `ifRevision` stored, and is refused with
  `settings_conflict`: the writer reads again, and sees the later write.
- **`status` is the driver's word on what a document started.** It is an optional sentence, at most
  1 KiB, which the dashboard shows beside the document: an index still being built, say, or refused by
  the model gate. A write never goes around the model gate: an index embeds through the `embeddings`
  capability (D-99), and that call is judged by the gate like any other (D-101). In a scope whose
  jurisdiction no model row serves (K-84) the gate refuses, the driver cannot know why beyond that
  refusal, and it reports the refusal in `status`. That is how a team learns its index is on and cannot
  embed.
- **A namespace is a fact of the release, like its catalog.** The approval of a release (D-65) records
  the list of namespaces it takes, possibly empty, beside its catalog; at most 16, each a fixed label
  `[a-z][a-z0-9-]{0,31}`, because it goes on the admin log. `substrat.selfcheck` answers the list as
  `settings` beside `operations`, and the canary compares the two. An approval made before this record
  has no such fact, and since an approval's facts are fixed when it is first made (D-65), that release
  counts as taking no namespace. The control plane refuses a namespace the running release does not
  take before anything is signed, so a release that takes none is never sent either operation, and a
  rollback to a release approved before this record stays possible.
- **A stored document is part of the store's data.** The driver keeps its documents in one table its
  dump carries under the reserved name `_substrat_settings`, with the columns `namespace` and
  `document`, one row per stored namespace, and present, perhaps empty, in every chain, as D-69 asks of
  every table. A driver names no table of its own so. The rows count toward the driver's
  `dumpPageMaxBytes` like any other; one is at most 16 KiB, so none can be the row too large for one
  stage that an export refuses. `substrat.commit-stage` replaces the documents with the stage's, as it
  replaces everything else, `substrat.wipe` removes them, and `substrat.size` counts them in the bytes
  the storage gauge reads; at most 256 KiB an object, and no quota refuses on it. A write that changes a
  document changes the dump's revision, as a commit, a wipe and an erase do (D-69). So a backup, a
  restore, a move and a copy of a scope take the settings with the data they describe, and need no path
  of their own. **The rows they stage are held to the same rules as a written document:** the table has
  exactly the two columns, each namespace is a label as above, and each document passes this record's
  own rules. The platform's caller refuses a stage page that breaks them, and so does a host loading a
  dump's stores itself. A restore, an uploaded dump's as much as a backup's and on the route as in a
  job, is refused at the page that breaks them, before it is staged and with nothing committed, and the
  refusal names the store and the namespace. A move or a copy that meets such a page, a snapshot's
  store job among them, fails there at once with the same refusal: the same page is refused every
  time, so it is not retried. So a store never takes by its data a document a write
  would have been refused. A restore's judgement of the roles a load applies reads only the scope's own
  `_substrat_roles` and `_substrat_tuples`, never a store's tables, so it neither takes nor refuses
  this one.
- **What a commit does without settings, said plainly.** A stage with no `_substrat_settings` rows,
  because its backup was taken before this record, under a release that took no namespace, or before
  anyone set one, leaves the store with no documents after its commit: every namespace is back at the
  driver's default, and an index is off until a team sets it again. **The dashboard's restore says so before it runs.** For each
  namespace the release takes, it warns when the backup holds no settings, or other settings than the
  live ones, so the team sees what the restore will leave switched off or changed before it confirms.
- **Four technical details, settled by the owner on 2026-12-12.**
  - The approval's `settings` fact is optional. Absent, the release implements neither the operations
    nor the table, and the platform never sends it either operation. An empty list means it implements
    them and takes no namespace.
  - The canary's documents come from the release itself, in `substrat_canary.json` (`settings` per
    namespace), because only the driver can judge what a valid document is.
  - The canary compares `_substrat_settings` apart from its fixture round trip. A store export that
    holds any other `_substrat_*` table is refused.
  - A restore, move or copy into a store whose running release has no settings fact drops
    `_substrat_settings` from the stage, so an older release still takes the data. The dashboard's
    warning above says so.
- **A namespace a release no longer takes.** A release whose approval records namespaces keeps the row
  of one it no longer takes, exports it, and stops acting on it. A release approved before this record
  knows nothing of the table and promises neither, so a backup taken while it runs may lack the
  settings, and restoring that backup clears them.
- **Racing writes.** A write that lands between a restore's stages and its commit is replaced by the
  commit: the restore wins, and the writer sees the restored revision at its next read. A write during
  an export chain moves the dump's revision, and the reader starts the chain again (D-69), as it does
  for any write.
- **A document holds configuration, never personal data and never a credential** (this record's own
  rule). The platform cannot read a namespace's meaning, so the rule is held by the review of a release
  (what a namespace's fields are) and by the team that writes the document, and the dashboard says so
  beside the editor. A document that wrongly holds personal data is not reached by `substrat.erase`,
  nor by a subject access export (D-74), and stays in the backups that carried it. A driver that needs
  a secret gets it another way, not through this record.
- **A fenced object refuses a write and answers a read.** `substrat.write-settings` joins
  `substrat.stage-page` and `substrat.commit-stage` as the platform writes a fence refuses (D-71).
- **The answer means the document is stored, not that its work is done.** The driver does its writing
  before it answers (D-71), within the per-call CPU limit. What a document starts, an index built from a
  revision on, say, runs in the driver's later calls by its own rules.

**A team's owner or admin sets it for a store of one of their scopes, and every write is recorded
under their name.** A scope here is one app's scope in a tenant, what the dashboard shows as an
install. The control plane serves three routes for one store of one scope:

- `GET /tenants/:t/scopes/:s/stores/:binding/settings` lists the namespaces the running release takes;
- `GET /tenants/:t/scopes/:s/stores/:binding/settings/:namespace` reads one document and its `status`;
- `PUT /tenants/:t/scopes/:s/stores/:binding/settings/:namespace` with `{ document, ifRevision }` writes it.

They are on the tenant credential's route list, pinned by path, absent from `BUILDER_ROUTES`, and open
to staff for a request a customer forwards. The binding must be one the version the scope runs
declares, as for a restore. They read and write configuration, not a scope's data, so the jurisdiction
gate on bulk exports (K-7, K-32) does not apply and no exemption like D-74's is needed. The dashboard
shows them as a section of the scope's Data tab, one per store, behind a new key
`dashboard:store-settings`, held by `owner` and `admin` as `dashboard:restore-app-data` is, and checked
by a check-only dashboard operation before the plane is called (D-74's door). A read and a write need
the same key.

The admin log records every write the plane signs, one row each: the tenant, the scope, the binding,
the namespace, the revision the writer asked from, the outcome (`written`, `unchanged`, `conflict`,
`refused`, `fenced`, or `unanswered` when no answer came), the revision after, the document's length
in bytes, the member on whose behalf it was made (from the signed tenant token) and the staff stamp
when there is one. The row does not carry the document: the admin log is kept without a window (K-70),
and nothing erases it. The team's Audit › Activity shows the row as that member. A read is not
recorded, since a document holds no personal data. Neither call is metered as the app's use of its
store. The routes, the key and the admin log are the control plane's; a host's own platform caller
sends the operations only for the platform's own paths, as it sends the others.

**This record gives an app no default document and the platform no schema for one.** A team sets a
document per store of its scope; a default an app declares, written by the platform when it provisions
the store, is a later record. The driver judges a document and its refusal is shown to the team, which
edits the JSON text; a JSON Schema per namespace in the approval, for a form and a check before
signing, is a later record too.

## Why

**The catalog is what an app reaches, and the owner decided administration is not in it.** An app
calls its store with a proof any of its operations can mint (K-64). A setting in the catalog would be in
reach of every operation the app writes, and a cap that bounds what the store holds would be lifted by
the code it bounds.

**A reserved operation is the path the platform already has to a store, and it carries everything a
setting needs.** The signature with the platform's key, the actor line (K-67), the nonce spent once,
the fence, the canary, and the platform's caller that parses each answer. A second path would need each
of them again.

**One general shape, so the next setting needs no new operation.** A namespace and an opaque document
serve a search index's start and cap and whatever a later part of a driver needs, without a change to
the platform's contract for each.

**A string and a digest, so two runtimes agree without a canonical JSON.** The store entry runs
JavaScript and Python drivers. A revision over the exact bytes needs no rule for number formatting or
key order, and lets the platform check that the driver stored what it was sent.

**A compare-and-set, because two people can edit one scope's settings at once.** Without it the
second write silently replaces the first.

**With the data, because a setting can name the data.** A start revision names a point in the store's
own history. A restore that brought back the data without its settings, or kept today's settings over
older data, could leave a setting naming a revision the store never had.

**The owner and the admin, because they can already replace the store.** Restoring an app's data,
which they may do, replaces every store of a scope. A setting changes less than that.

**No document in the admin log, because it is kept for good.** The row says who changed what and when;
the document is the store's, where a restore, a wipe and the scope's deletion reach it.

## Alternatives rejected

- **One `substrat.module-settings` that reads or writes by what its body holds.** The fence decides on
  the operation's name, before any driver code runs, so a read and a write need two names. And
  *module* is the platform's word for a part of an app (D-75), so a driver's settings are named by
  namespace instead.
- **Settings as catalog operations.** Against the owner's decision, and in reach of every operation
  that mints a proof.
- **The store entry keeps the documents in its own storage and hands them to the driver as a
  capability (D-99).** They would sit outside the dump, so a backup, a restore, a move and a copy
  would each need a second path for them. The driver would still need a way to learn of a change, and
  the entry would hold state for each driver.
- **The control plane keeps the document of record and applies it again after a restore, a move or a
  copy.** It is a new directory table per store and namespace, a step after every path that changes a
  store's data, and two copies that can disagree. A start revision names the store's own data and may
  not exist in an older backup, so a setting kept apart from the data could name a point the restored
  store never had, and the plane would have a second copy to keep in step.
- **Namespaces in the registration, where D-99 puts capabilities.** A capability reaches a platform
  service; a namespace reaches nothing outside the object. It is part of what a release serves, like
  its catalog, and in the registration every new one would be a change to this repo as well as an
  approval. So the registration names what a driver may call (D-99), and the approval what it may be
  told (this record).
- **Named fields for a start and a cap in the platform's contract.** They fit one driver's index, and
  the next setting would be another change to the contract.

## Consequences

- **Contracts.** The two operations join `RESERVED_STORE_OPERATIONS`, and with it the envelope's closed
  list of what audience `platform` may send. Their inputs and answers are defined beside the others.
  `substrat.selfcheck`'s answer gains `settings`, which is additive, and the approval's facts gain the
  namespaces.
- **Build order.** One change adds the names to the contracts list, regenerates
  `control-plane-api/src/store-entry.generated.ts` from it, and teaches the Python entry and its counter
  driver (`store-entry-python`), the kernel's caller and the canary, so no entry verifies against a list
  the plane does not use. Nothing sends either operation until a release whose approval records a
  settings fact runs, and such a release is uploaded with an entry that admits them.
- **Both store entries.** The fence's platform writes gain `substrat.write-settings`, and the comment
  over them in `store-entry/fence.ts`, which names the writes a fence stops, says so.
- **The kernel's platform caller** takes the two operations, checks a document before sending it,
  parses the answers, and checks the revision against the digest of what it sent. A host's
  `invokeReservedStore` (Cloudflare and SQLite) reaches them through it unchanged.
- **The canary** asks the settings operations only of a release whose approval records a settings
  fact. Its step helper turns any throw into a 502, so the settings steps expect `settings_unknown` for
  a namespace no release takes as the passing answer. On a fresh object every recorded namespace reads
  `null`. A document written is read back; after a stage of the object's own export is committed it is
  still there; after the wipe it is gone. The tests that change are
  `control-plane-api/test/store-releases.test.ts` (the call order, and the set equality with
  `RESERVED_STORE_OPERATIONS`, which holds for a release with a settings fact), and
  `contracts/test/scope-stores.test.ts` and `contracts/test/scope-store-envelope.test.ts`, which list
  the reserved operations.
- **The test drivers** answer `settings_unknown` to every namespace:
  `contract-tests/src/scope-store-runner-suite.ts`, `contract-tests/src/counter-runner.ts`,
  `control-plane-api/store-entry/counter.ts` and `store-entry-python/src/driver_counter/store.py`. The
  suites hold every host to the two operations.
- **The control plane** gains the three routes and a `HostAdmin` write that records the admin log row;
  the dashboard gains the key, its check-only operation and the section.
- **The dashboard's restore** reads each namespace's settings from the backup and from the live store
  before it runs, and warns when the backup holds none or other settings than the live ones.
- **A local run** sends the two operations through the dev host's platform caller, as the hosted one
  does (D-93).
- **The lists of the platform's store operations** in `apps/docs/concepts/scope-stores.md` and
  `docs/rfc/scope-stores.md` gain the two when this is built.
