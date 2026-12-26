---
description: "The four audit witnesses (outbox, denials, admin log, access log), what a refusal may say to whom, and how events drain from every scope into an Iceberg table in R2."
---

# 13. The audit trail and the lake

"Audit log" is one phrase for several records, kept in different places, by different code,
under different retention. Asking which one is *the* audit log is how a compliance question
gets a confident wrong answer. So this chapter names each witness, then follows the one that
leaves the scope: the event stream, drained into a table that SQL can query across the whole
fleet.

## Four witnesses, and what each one saw

| Record | Lives in | Written by | Witnesses | Kept |
|---|---|---|---|---|
| **The outbox** | each scope | the kernel, inside the operation's transaction | every *allowed* mutation, with actor, authorization chain, impersonation, delegation, operation, version, and the request it belonged to | 90 days after it is drained to the lake, then in the lake |
| **The denial log** | each scope | the kernel, after the rollback | every *enforced refusal*: actor, permission, node, operation, impersonation, delegation, request | for the life of the scope |
| **The admin log** | the control-plane directory | every audited `HostAdmin` verb | every *privileged change*: who provisioned, suspended, granted, admitted, rewound, reaped, with before and after | **never swept**, and it outlives a reaped tenant |
| **The access log** | the directory, then R2 | every staff or delegated read | every *look*: who read what in which tenant, for whom, with how many rows | drained to R2, pruned per retention |

The delivery journal (chapter 5) is a fifth record, but it is an operational one. It says what
happened to an event, not who did something.

Read the table by columns rather than rows, and each record covers a gap the others leave:

- The outbox cannot see a refusal, because a refused operation rolls back its own events. That
  is why denials are written separately, after the rollback.
- Neither scope-local record can see a change made *to* the scope from outside, such as a
  suspension, a role grant or a rewind. The admin log exists for that.
- None of the three records a *read*. When a staff member or the dashboard opens a tenant's
  records, the access log is the only witness. It names the method, the tenant, the scope and
  the parameters, so "who looked at this customer's data" has an answer. Nothing in the
  product shows it yet. It is answered from the directory or from the R2 copies.

## The admin log, precisely

Each row holds `actor`, `action`, `tenant_id`, `scope_id`, `vertical`, `before`, `after`,
`caused_by` and `at`. When an executor wrote the row, `caused_by` is the event that set it off
(chapter 5), so an automated change links back to the domain event behind it.

Two properties are worth knowing exactly.

**It is never swept.** Grant provenance and bookkeeping-law retention both depend on it, so it has
no TTL and no retention phase. Its growth is handled by bounding *reads*: the HTTP surface pages,
and a cursor walks the whole thing. When a tenant is reaped, its scope data and personal
directory rows are destroyed and its admin-log rows are **kept**. The record of what was done to
a tenant has to outlive the tenant.

**The row commits with the change.** An audited directory write now writes its state and its
admin row in one transaction, on both adapters, so a refused row can no longer leave a change
unrecorded. That used to be a documented window: the verb committed, then wrote its row, and a
crash between the two left a change with no row. A change that crosses into a scope cannot share
the directory's transaction, so it writes an **intent** row before the scope change and an
**outcome** row after it, and a change that failed halfway is legible rather than absent. The
same ordering has always been the rule for the two verbs where a missing row is the harmful
half-state: a point-in-time rewind records its intent *before* it destroys anything, and an
impersonation session is logged before the session is handed back.

In the dashboard this is the **Audit** page. It is a team page rather than an app tab, because
some entries, such as role changes and entitlements, name no app at all.

## A failure's text stays where it came from

One more record is new, and it exists so an answer does not become a leak. A promote, a
provision or a store call can fail for a reason that came from somewhere else: another
tenant's deployment, an object store, an upstream service. That text used to go back in the
response.

Now a confined caller, such as a tenant credential or the builder, is answered with a fixed
sentence and a **reference**. The text goes to the platform's own log line and to a staff-only
row under the same reference, so an operator can find it from anything the caller quotes.
Whether a caller is confined is decided by the request's principal alone, never by a tenant
or scope the request names. The reference is always the platform's own id. An upstream
service's trace handle is kept on the staff row only. The same rule reaches the platform-intent
journal, which withholds another deployment's text from the scope that reads its outcome.

The entitlement refusal had a quieter version of the same leak. Its detail listed every key
the tenant held, which are the names of its other apps, to any signed-in member, in a sentence
apps tend to print on screen. The list is gone from the answer, and the diagnosis moved to a
server-side line keyed by the request id.

## The access log: looking is an act

Every read the control plane makes into a scope on someone else's behalf writes a row. That
covers the history, facet, cause, effect and same-call reads from chapter 12 and the denial
summary. This includes the dashboard's own delegated reads. A tenant's admin opening
a record in their own app is recorded, not just staff doing it. A delegated read now also names
the person it was made for: the dashboard reads with its team's credential, which carries the
signed-in person, and a row used to name only the platform service. Rows written before that
column read as "not recorded", not as nobody. The platform's own bookkeeping reads, the ones its
pass makes to do its job, write **one** row per pass rather than one per read; one per read was
what first put this log past what the pass could ship.

The access log does not stay in the directory. The platform sweep's last phase ships unshipped
rows to R2 as newline-delimited JSON, stamps them as drained, and only then prunes them from the
directory. The order is the whole design. The sink must be durable before it returns, because
everything downstream treats a returned ship as proof the evidence exists outside the directory.
A sink that buffered and returned early would turn a retention policy into data loss. The R2
copies are pruned only if a retention period has been configured.

Both directory logs also go to the lake, where a control plane is given the lake's stream, which
in the repository is production. What leaves is a **projection** chosen per action and per read
method: ids, statuses, counts and the like, never free text or a before-and-after body. The
directory keeps the whole row. Keeping only a recent window in the directory and reading older
rows from the lake is built for two operational data sets and switched off, and it never applies
to these two logs: a projected copy is not the record.

## Tier 2: the event stream leaves the scope

Chapter 2 made a trade: every scope is its own database, so no query crosses scopes. For
operational reads that is the right trade. For history it is a real cost. "Every invoice basis
exported across all tenants last quarter" should not be ten thousand reads and a fold.

So the platform keeps three tiers of data:

1. **Operational**: each scope's own SQLite. Live, exact, one scope at a time.
2. **Exact history**: every event from every scope, in one table, queryable with SQL.
3. **Telemetry**: sampled request data (chapter 12). Cheap, approximate, never evidence.

Tier 2 is **the lake**.

### How an event gets there

```
_substrat_outbox (each scope)
  │  platform sweep, event-drain phase: read undrained → ship → stamp drained_at
  ▼
control-plane worker ── EventSink ──▶ Cloudflare Pipelines stream
                                          │  INSERT INTO sink SELECT * FROM stream
                                          ▼
                                 Iceberg table kernel.events, in R2 (Data Catalog)
```

Tracing each hop:

**The drain is a sweep phase.** It runs after the reaps, before the access-log drain, over every
active scope, up to 200 events per scope per pass. The pass never loops over one scope. Where a
scope has more, the pass reports it `incomplete` and leaves the rest to that scope's own drain
object, which ships a batch at a time until one comes back short. A pass that finds the object
still at work ships nothing for the scope. The control plane reads undrained rows over
the app's `/internal` surface, ships them, and stamps them drained.

**Read, ship, stamp is at-least-once, on purpose.** Stamping before shipping would lose events
on any crash in between. Stamping after means a crash re-ships, so the lake can hold the same
event twice. Every row carries its event id, which makes the duplicate recognisable: **dedupe on
`id` before counting anything.**

**A row that will not decode is stepped over, never shipped.** Such a row can only come from a
restored dump, since the kernel writes every outbox row. The drain leaves it undrained and ships
the events behind it. It is never sent in a guessed-at form: the lake is append-only, so a wrong
row could not be taken back. The cost is a gap: that event is missing from the lake for as long
as the row stays unreadable. The sweep reports the skipped ids on every pass, and the event is
still in the scope, where `readHistory` returns it with a `decodeError`. The platform checks
every event against the published schema once more before it ships, so an app on an older
version, which does not check its own, cannot send a malformed event into the lake either. One
read looks at no
more than ten times its batch, so a scope whose next few thousand rows are *all* unreadable
ships nothing until the dump is repaired, and the report says so.

A scope can also ship its own events, within five minutes of a commit, instead of waiting for
the pass (chapter 11). That is built and switched off, and with it on the pass's phase only
rescues what was left.

**Draining copies first, then lets go.** A drained event stays in the scope for 90 days, so
`readHistory` and every chapter 12 view still read it there. After that the sweep prunes it, as long
as nothing in the scope still needs it: a consumer that has not taken it yet (or gave up on it), a
type another app imports, an entity's newest event, which its version is read from, or a type's
newest event, which freshness reads. Older history is the lake's, and so is every chapter 12 view
beyond 90 days: a process map over a pruned scope sees an older entity as found mid-life. A consumer
added later starts from what the scope still holds. An offline mirror resuming from before the pruned range is told to resync rather than
handed a gap.

**The schema is generated.** The lake's columns are derived from the outbox DDL by a tool, and
`lint:lake-schema` fails CI when the two disagree. So an envelope field added to the kernel
cannot silently fail to reach the lake. The pipeline's SQL is `SELECT *` for the same reason: a
record whose job is completeness should pass a new field through or fail loudly, not drop it
without a word.

```
id, type, schema_version, occurred_at,
tenant_id, scope_id, actor, entity_type, entity_id, pii_class,
subject_id?, payload?, authorization?, impersonation?,
operation?, version?, caused_by?, invocation_id?,
bytes
```

`drained_at` is not shipped, since it is a fact about the scope, not the event. `bytes` is added
by the shipper and is the row's serialized size. Chapter 14 explains why that column exists.

**Files roll on size or time**: parquet with zstd, at most 100 MB or 300 seconds, whichever comes
first. At real outbox volumes the timer always wins, so history reaches the lake about five
minutes after the drain ships it. The sweep itself runs every fifteen minutes. Freshness is
Tier 1's job.

### Rebuilding it

A lake table can need recreating, for example after a schema change. The outbox keeps a drained
event for 90 days, so a rebuild can reach back that far from the scopes themselves. Older history
has to come from the old table or another copy before that table is dropped. **Redrain** clears the
drained stamp on retained events stamped before a given instant, so the next sweeps ship them again. It is a staff-only, audited admin verb, and the
script that drives it works one scope at a time in bounded batches. The same verb will also
just count a window — how many rows a redrain would reopen, reopening none of them — which is
what the script's dry run reports before anyone commits to the re-send.

Provisioning the lake is deliberately **not** automated in CI. The script that declares the
bucket, table, stream, sink and pipeline runs as the operator's own `wrangler login`, checks the
live configuration for drift, and refuses to recreate a table that holds snapshots unless the
operator names that exact table as the one whose history they are discarding.

## Querying it: R2 SQL

The table is Iceberg in R2, so R2 SQL reads it directly. Here is the query the platform uses to
measure per-tenant event volume, with duplicates removed first:

```sql
SELECT tenant_id, SUM(bytes) FROM (
  SELECT DISTINCT tenant_id, id, bytes FROM kernel.events
) GROUP BY tenant_id
```

The same shape answers audit questions that no single scope can: every event a given actor
produced across every tenant, every change made under impersonation in a month, or every call
from a version later found to be faulty.

Here is what **is not built**, stated where you would otherwise assume it was:

- **A gateway exists, and it is off.** `GET /tenants/:tenantId/lake/events` on the control
  plane reads one tenant's events, newest first, filtered by scope, type, entity, actor,
  operation, version, impersonation and time window. The tenant comes only from the path:
  the filters have no tenant field and unknown keys are refused, the gateway writes
  `tenant_id = '<that tenant>'` as the first condition of every query and builds the SQL
  itself from a closed list of columns, and an answer that holds any row of another tenant is
  refused whole. It returns the envelope only: no payload, subject, authorization chain or
  impersonation record, because of the next point. Every read writes an access-log row before
  anything is returned. Staff can read any tenant. A team can read its own, through the
  dashboard's `GET /api/teams/:team/lake/events`, if the person asking holds
  `dashboard:read-event-lake` (owners and admins). A team's read must name a `since`, and its
  window may span at most 31 days, because the lake is one table for every tenant and only a
  time window narrows what a query scans. It answers 501 (the dashboard says
  `available: false`) until an operator configures it: its R2 SQL client has not yet been run
  against the real lake, and the dashboard has no screen for it yet. Until it is switched on,
  the lake is queried, as before, by whoever holds read credentials for the bucket, which
  means operators.
- **Erasure reaches the lake only for sealed rows.** Unless the control plane's
  `LAKE_PAYLOAD_SEAL` switch is `off`, the drain seals each payload that carries personal data under
  its subject's own key on the way out, the way a backup is sealed. The key lives in the
  directory and an erasure destroys it, so the lake's copy can no longer be opened. An event
  about a subject who is already erased ships with no payload. Sealing is the default, and a
  control plane without its wrapping key holds its lake back rather than ship in the clear. Rows
  shipped in the clear, before sealing was set or with the switch `off`, hold their payloads
  unsealed: **an erased subject's payloads in those rows survive in Tier 2**, and a deployment
  that drains to a lake has to account for that. So does an event classified as carrying no
  personal data, which ships as it is. Only the payload is sealed; `subject_id` and the other ids stay readable.
- **No lake retention policy** is configured. Snapshot expiry and compaction are the catalog's
  defaults. That is a statement about what the platform sets, not something the platform can check:
  a lifecycle rule added by hand on the bucket would not be seen. So the window prunes of the
  directory's audit and ledger logs, which leave a row only in the lake, start only when the lake's retention is declared
  (`DIRECTORY_LAKE_RETENTION_DAYS`: `none`, or a number of days at least the prune's window plus 30; unset
  or anything else refuses it), and a person confirms the bucket's rules before declaring it. The storage-sample prunes
  are outside this: they delete samples of use, not an audit record, past their retention as before.

## What an app holds about one person

Erasure answers "forget me". Its counterpart, a data subject's right of access, answers "what do
you hold about me", and the dashboard runs it: a team's owner or admin, holding
`dashboard:subject-access`, opens **Personal data** in an app's Data tab, gives the person's id,
a one-line reference that is not their name, and confirms their identity. Back comes a JSON
package and a self-contained page with no script in it.

The read goes **through the same plan erasure uses**, and a contract test reads a subject and
then erases the same one and holds the two counts to each other, so what access shows is what
erasure would reach. Every outbox event keyed to the person is included, as is the whole row of
every entity declared `blank` or `delete`. An entity with custom erasure is *named* as unreached,
because erasure reaches it only through a hook that writes. Other people in the package are
masked with a salt fresh per package, and the package says what it lacks: recipients read
`not-available` rather than an empty list. A scope with a platform store is refused, naming the
binding, until a store can answer the question; a subject too large for fifty pages is refused
rather than truncated. Every request is an admin-log row with counts and the reference, never
the content.

## Erasure reaches the module's own tables

An audit envelope surviving erasure does not mean a person's details should survive
in the app's rows. Entities now declare their subject mapping and erasure mode:
blank the erasable fields, delete the row, or use the module's synchronous
`onSubjectErased` hook for domain-specific cleanup. The hook can reach only that
module's declared model tables. Registration refuses a missing erasure declaration,
or custom erasure without a hook.

Both adapters run this module cleanup and the spine redaction in one transaction.
That closes the earlier gap where erasing a subject cleaned the kernel's records but
left the app's customer row intact. Subject-linked pending mail is cancelled too.
The declaration still needs to identify the subject correctly; it cannot discover
personal data hidden in an unlinked free-text field or in another app's derived copy.
The lake limitation above remains a separate boundary.

An erasure request also fans out to every **store** a scope is connected to (chapter 2), and is
fenced against a store being attached mid-erasure. A binding an app has since dropped stays
reachable from every version that declared it, which is what makes the fan-out complete rather
than best-effort.

It reaches past the app, too. Erasing a person at the app that is the **people master** (chapter
8) asks every app depending on it, in that tenant, to remove the person's login and seat rows,
the roles seated for them and their copy of the profile. The receipt names each dependent and
what it answered, and one that does not answer is kept as outstanding and asked again until it
does. And a message the delivery broker (chapter 5) still holds about the person is erased with
them.

## Exports

A tenant's data can be exported in full: every scope's dump, plus directory rows and, in
unmasked mode, the tenant's admin-log entries. That is the portability export. It is a staff
route today, not a self-service one.

## Denials stay home

The denial log has a `drained_at` column and no drain. Denials stay in their scope. They are
readable per scope, summarized by operation in the dashboard's Flow view (chapter 12), and
listed in the console's per-scope panel, but they do not reach the lake. A fleet-wide
"what was refused" question is still a fold over scopes.

---

**Next:** [Metering and billing →](/book/14-metering-and-billing)
