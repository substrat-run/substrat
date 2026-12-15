# Tock (measured file loads)

`demos/tock` — turning delivered files into numbers you can stand behind. You declare what a
file is supposed to contain, Tock reports what actually arrived, and a correction lands as a
new run beside the old one rather than on top of it.

::: warning In progress
Runs locally end to end — drop a file, model it, count it, read the report. Not deployed, and
the concept's later slices (object storage, the lake, a query gateway) are not built. The
approved design is
[`demos/tock/spec/concept.md`](https://github.com/substrat-run/substrat/blob/main/demos/tock/spec/concept.md).
:::

## Overview

Tock exists for a shape none of the other demos show — **a schema the user edits at runtime,
and data that is allowed to disagree with it**. Manyfold also lets an admin define content
types as data, but it *refuses* at the boundary: a body that does not match its type is
rejected, so nothing can deviate. Tock accepts and records instead, because an archive that
drops an event for carrying an unexpected field has lost the very thing worth knowing.

What it proves:

- **Declared-versus-observed is a first-class answer.** A schema records what was *decided*;
  an observation records what actually *arrived*. Tock stores both, so "this field turned up
  and nobody modelled it" and "this field was declared and has never appeared" are findings
  rather than silences. No tool that samples telemetry can produce the second one — absence
  of evidence is invisible to a sampler — and Substrat can, because the declaration is a fact
  the platform already holds.
- **A correction supersedes without destroying.** Re-running a period with a corrected rule
  writes a **new run**; the earlier one stays stored and readable with the rules it used
  attached. There is deliberately no `superseded_by` column: immutable means not one field,
  so which run is current for a period is *derived* — the latest counted one covering it.
- **Provenance is a column, not a policy.** Every count names the run that produced it, and
  every run names the rules that were in force, by **content hash** rather than by name. A
  bot list called `2026-03` can be edited upstream without its name changing, so a name
  records which list we meant and a hash records which rules we applied.
- **Absence is never a value.** A missing measure stays empty and a sum skips it, because a
  measure defaulted to zero is invisible in a total and silently wrong. A dimension that was
  absent gets its own bucket rather than a fabricated one, and adding a field to a schema
  never back-fills history with a placeholder.
- **The personal data is a hash with an expiry date.** Raw addresses are never stored: they
  are hashed with the day's salt at profiling. Destroying that salt is the erasure, and the
  limit that follows — an individual's request cannot be honoured field by field, because the
  mapping from person to key is exactly what was destroyed — is written into the design
  rather than discovered later.

## At a glance

| | |
|---|---|
| **Package** | `@substrat-run/demo-tock` |
| **Published modules composed** | *none* — kernel only. The nearest candidate is [metering](/engines/metering/), and the concept says why it does not fit: a one-row-per-observation ledger is the wrong shape at log volume, and its closed-period floor forbids exactly the re-run this app exists to perform |
| **Own tables** | `tock_sources` · `tock_schemas` · `tock_variants` · `tock_output_schemas` · `tock_mappings` · `tock_runs` · `tock_source_files` · `tock_rule_states` · `tock_salts` · `tock_observations` · `tock_field_history` · `tock_rows` · `tock_rollups` · `tock_labels` — fourteen |
| **Permission surface** | 4 keys — `report:read` · `row:read` · `run:manage` · `schema:manage` |
| **Auth** | [OIDC only](/concepts/identity), like every other demo here |
| **Apps** | API (`:8880`) + one React app (`:5280`) — seven panes over one API: ingest, kinds, schema, outputs, runs, findings, report |
| **Status** | Working — demo seed |

## The lifecycle

A **run** is one delivered file taken through to a set of counts.

```
received ──▶ profiled ──▶ mapped ──▶ counted
   │            │            │
   └────────────┴────────────┴──▶ failed
```

Three transitions must not be skippable, and the third is the one that carries the design:

1. **You cannot map a run before profiling it.** Mapping an unread file is guessing with the
   evidence sitting right there unread.
2. **You cannot count a run before mapping it.**
3. **A counted run is immutable and no run is ever deleted.** Not one field.

## Who is denied what

| | read reports | read raw rows *and source files* | run the lifecycle | edit a schema |
|---|---|---|---|---|
| **viewer** | ✅ | ❌ | ❌ | ❌ |
| **analyst** | ✅ | ✅ | ✅ | ❌ |
| **modeller** | ✅ | ✅ | ✅ | ✅ |
| **admin** | ✅ | ✅ | ✅ | ✅ |

The cut worth noticing is the second column, and it covers **two things on purpose**. The raw
rows carry a pseudonymous subject key; the stored source file carries the addresses that key
was derived from. They are the same data in two shapes, so a download guarded by the reporting
permission would be a way around the whole table.

Counts are readable by everyone, including a viewer, because a report nobody can open is not a
report. What separates the roles is who can *change* a number: only a modeller writes a schema
version, and mapping a run merely *selects* one.

## Run it

```bash
pnpm --filter @substrat-run/demo-tock dev
# issuer  http://localhost:8879   (sign in by picking Ines, Tomas, Wren or Petra)
# api     http://localhost:8880
# web     http://localhost:5280
```

The API is Tock's generated worker entry, run in workerd by
[`substrat serve`](/reference/cli#serve), with Fjord Audio's three people seated in it. Petra
admins another publisher, which the scenario test holds; locally she is a stranger, and the
scope's owner seat is open until somebody claims it, as on a new install: the first stranger to
sign in takes it. `sample/` holds files to upload.

Sign in as **Ines** to model a schema, **Tomas** to run the lifecycle but not write one, and
**Wren** to see the counts and be refused the rows. The app filters nothing — a viewer seeing
less is the permission model on screen, and a 403 is rendered as a 403 rather than hidden
behind a missing button.

Three routes are **not** operations. Two of them touch bytes, which module code cannot; the
third exists because one scope invocation is too small for a large run:

```
POST /api/sources/:key/upload      the file itself; the route hashes it, stores it,
                                   reads the period out of it, and opens the run
POST /api/runs/:runId/profile      reads those bytes back, re-checks the hash, parses,
                                   and profiles in batches
POST /api/runs/:runId/count-all    calls tock/count-run again and again until the
                                   operation reports the run complete
```

The first two are the whole trust boundary. `tock/profile-run` declares no HTTP route, so
nothing mounts it and a browser cannot hand records in — the parsing happens in the route,
over bytes the scope stored. They are kept in the scope's attachment store, on the source the file
was delivered to, readable with `row:read` like the rows themselves, and stored so that no text
extractor reads them: a search index over them would be a second copy of the personal data
`row:read` guards.

The third is about size, not bytes. `tock/count-run` is a real operation with its own mounted
route, and it counts **one chunk** per invocation — that is the honest surface, because an
operation runs inside a single scope invocation and a big file does not fit in one. A caller
who wants the whole run asks `count-all`, which is only the loop: the same input, handed to
every pass, so a run counted through it records the same provenance as one whose chunks the
caller drove by hand.

**Nothing about a file's shape is assumed.** The upload route sniffs the format (CSV or JSON lines)
and, for CSV, the delimiter — comma, semicolon, tab or pipe — because shape is a property of
the bytes. Which column carries the instant, and which the subject, is a judgement only a
person looking at the file can make, so the app proposes and you confirm. Nested JSON is
flattened to dotted paths (`customer.billing.city`), and an array becomes one field holding
its JSON rather than one field per index — indexing would manufacture the field explosion the
findings view exists to report.

A subject column is optional. Without one there is nothing to de-duplicate on, so every row
counts once — the right answer for a file of facts, the wrong one for request logs.

Three samples to drive it with: `sample/2026-03-14.csv` (comma), `sample/members-semicolon.csv`
(semicolon, spaces in its column names) and `sample/orders.jsonl` (nested JSON).

`test/scenario.test.ts` replays the concept's section 8 headlessly, and
`test/entity-checks.test.ts` generates, from the declared model, the behavioural pair that
proves each entity-scoped handler honours its permission.

## Modelling a stream that holds several shapes

A delivered file rarely holds one kind of record. Declare the fields whose values tell kinds
apart — in order, outermost first — and each record is classified as it is read, by the
**longest** matching prefix. A kind nobody declared is kept and reported, never dropped.

Schemas **stack**: the envelope is declared once and a kind declares only what it adds. So a
stream with sixteen common fields and eleven sub-kinds describes them once, and an empty
middle level reads as a fact about the stream rather than an omission.

What you **count** is separate from what arrives. A source declares stable **output shapes**
and a mapping carries each kind into one, so a producer renaming a field costs a new mapping
version rather than a break in the numbers — and two kinds that measure the same thing
collapse into one shape whose counts are comparable.

A mapping is a **correspondence table** and deliberately nothing more: an output field, and
which arriving field becomes it. No expressions, no conditionals, no arithmetic. A value that
needs computing belongs in the producer, where it can be tested.

## Deliberately out of scope

Any second store — no object storage, no external query engine, no long-term archive;
everything lives in the workspace's own database, and the table shapes are chosen so the
storage can move later without an operation changing. Files arriving on their own, distinct
counts across arbitrary date ranges, vendored rule lists, and a general query surface are all
out too.

And **anything real-time**. A run is a batch over a delivered period, and the counts are as
fresh as the last file that arrived. The name is a clock, which is exactly why that is written
down: the interval is what ticks over, not the data.
