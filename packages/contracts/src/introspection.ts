import { z } from 'zod';
import { eventId } from './ids.js';
import { isRuntimeTable } from './runtime-tables.js';
import { assertStorableCells, scopeDumpRows, scopeDumpRowsJson } from './dump-cells.js';
import { namesSpineTable, referencedTables, tokenizeSql, type SqlToken } from './sql-tokens.js';

/**
 * Read-only introspection of a scope's own database — the console/dashboard "Data"
 * view (kernel-design §5.4's admin-query RPC, cashed in as two narrow primitives).
 *
 * This is an OPERATOR read, not module code and not an operation: it reaches a
 * scope's SQLite directly through `HostAdmin`, so it takes a `PlatformActorId` and
 * records to the staff access log (K-24) like every other directory read. It is
 * deliberately *read-only and table-shaped* — there is no user-supplied SQL, only a
 * table name validated against the live schema plus a bounded page — so there is no
 * write path to forge the spine and no injection surface to guard.
 */

/**
 * One table in a scope's database. `system` marks the platform's own spine tables
 * (`_substrat_*`) and SQLite internals (`sqlite_*`) so the UI can group them apart
 * from the vertical's own data — reads of them are allowed (projections read the
 * spine); it is only writes the module rules forbid.
 */
export const scopeTable = z.object({
  name: z.string().min(1),
  rowCount: z.number().int().nonnegative(),
  system: z.boolean(),
  /**
   * For a table with a `revoked_at` column, the number of its rows whose `revoked_at` is null;
   * `rowCount` beside it counts every row. Nothing more is read into it here: it is a count by that
   * column, for any table that has one, a vertical's own included. For the platform's tables that
   * tombstone rather than delete (`_substrat_roles`, where a dropped role is kept revoked, #2531,
   * and the tuple tables) it is what is in force; for a vertical's table it is whatever that column
   * means there. Scope health reads it for `_substrat_roles` alone. Absent for a table without the
   * column, and from a host that predates it, which kept no role tombstones, so its `rowCount` is the
   * live role count there.
   */
  liveRowCount: z.number().int().nonnegative().optional(),
  /**
   * Set on a text index that reads its rows from another table (`content='<table>'`) and cannot
   * read them, most often because that table is gone: what SQLite answered. Its `rowCount` is then
   * the documents it indexed, or 0 when it keeps no count. Absent for every readable table.
   */
  unreadable: z.string().min(1).optional(),
});
export type ScopeTable = z.infer<typeof scopeTable>;

/**
 * A text index a dump, a dump page or a copy's estimate left out because it could not be read:
 * an index whose rows live in `contentTable`, which is the data, so leaving it out loses no row.
 * A table that holds rows of its own is never left out this way: it fails the read instead.
 */
export const unreadableIndex = z.object({
  name: z.string().min(1),
  contentTable: z.string().min(1),
  error: z.string(),
});
export type UnreadableIndexRecord = z.infer<typeof unreadableIndex>;

/**
 * A bounded page of rows from one table. `columns` is the column order; each row in
 * `rows` is a positional array aligned to it (JSON values — SQLite text/int/real/
 * null/blob-as-null). `rowCount` is the table's TOTAL row count, so the UI can page.
 */
export const scopeTablePage = z.object({
  table: z.string().min(1),
  columns: z.array(z.string()),
  rows: z.array(z.array(z.unknown())),
  rowCount: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type ScopeTablePage = z.infer<typeof scopeTablePage>;

// The default and hard ceiling on a page — a browser reads a screenful, never the
// whole table, and the ceiling is what keeps a scope's DB read from becoming a dump.
export const SCOPE_TABLE_PAGE_DEFAULT = 50;
export const SCOPE_TABLE_PAGE_MAX = 200;

/**
 * What `readScopeTable` accepts. `table` is validated against the live schema by the
 * adapter (an unknown name is rejected, never interpolated). `limit` is clamped to
 * [1, SCOPE_TABLE_PAGE_MAX]; `offset` is a non-negative row offset for paging.
 */
export const readScopeTableInput = z.object({
  table: z.string().min(1),
  limit: z.number().int().positive().max(SCOPE_TABLE_PAGE_MAX).default(SCOPE_TABLE_PAGE_DEFAULT),
  offset: z.number().int().nonnegative().default(0),
});
export type ReadScopeTableInput = z.infer<typeof readScopeTableInput>;

/**
 * One record's history (#1235): the entity whose story to read, and where to
 * continue. Cursor-paged rather than offset-paged, unlike the table read above —
 * `readHistory` pages by the outbox id, so a new event arriving mid-walk cannot
 * shift a page boundary and duplicate or skip an entry.
 */
export const entityHistoryInput = z.object({
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  limit: z.number().int().positive().max(SCOPE_TABLE_PAGE_MAX).optional(),
  cursor: z.string().min(1).optional(),
});
export type EntityHistoryInput = z.infer<typeof entityHistoryInput>;

/** Which event to walk back from (#1237), and how far to follow the trail. */
export const eventCauseInput = z.object({
  eventId,
  /**
   * How many links to follow. Capped, and the walk reports `depth` rather than
   * trimming quietly — a chain cut short without saying so reads as a complete one.
   */
  maxDepth: z.number().int().positive().max(100).optional(),
});
export type EventCauseInput = z.infer<typeof eventCauseInput>;

/** Which event to expand forward (#1237), and how much of the tree to build. */
export const eventEffectsInput = z.object({
  eventId,
  /**
   * A cap on NODES, not on depth: a wide fan-out fills a screen exactly as a deep one
   * does. The walk reports `depth` rather than trimming quietly.
   */
  maxNodes: z.number().int().positive().max(500).optional(),
});
export type EventEffectsInput = z.infer<typeof eventEffectsInput>;

/**
 * Which call to read whole (#1237), and how many of its events.
 *
 * The id is the one `invocationLog` mints and writes on the call's log line, so a string
 * rather than a ULID schema: the transport carries it through `InvokeOptions` and the
 * read's job is to match it, not to judge it. Bounded so a crafted id stays a lookup.
 */
export const invocationEventsInput = z.object({
  invocationId: z.string().min(1).max(128),
  /** Capped like the other reads; a call that did more says `truncated` rather than trimming quietly. */
  limit: z.number().int().positive().max(500).optional(),
});
export type InvocationEventsInput = z.infer<typeof invocationEventsInput>;

/**
 * One page of a scope's dead-lettered deliveries (#1525), newest event first.
 *
 * The cursor is the last entry's `eventId|consumer` — the pair the walk orders by, since
 * one event can give up on several consumers — and is exclusive, like every list read.
 */
export const deadLettersInput = z.object({
  limit: z.number().int().positive().max(SCOPE_TABLE_PAGE_MAX).optional(),
  cursor: z.string().min(1).max(512).optional(),
});
export type DeadLettersInput = z.infer<typeof deadLettersInput>;

/**
 * What to group an event facet by (#1239 stage 1). Either an envelope column —
 * facts the kernel stamps and can never be erased — or one field of the fat
 * payload, which CAN be erased and is therefore counted differently (see
 * `eventFacetResult.erased`).
 *
 * A payload field is a single name, validated rather than interpolated: it
 * reaches SQLite as a bound JSON path, so the pattern here is what keeps the
 * query shape fixed. Nested paths are a deliberate v1 omission, not an oversight
 * — one level answers "which currency", and deeper paths want their own thought
 * about arrays.
 */
export const eventFacetGroupBy = z.union([
  z.object({ kind: z.enum(['type', 'actor', 'operation', 'version', 'entityType', 'piiClass', 'invocation']) }),
  z.object({ kind: z.literal('payload'), field: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/) }),
]);
export type EventFacetGroupBy = z.infer<typeof eventFacetGroupBy>;

/** The outbox slice to facet (#1239). Narrow first, then group. */
export const eventFacetInput = z.object({
  groupBy: eventFacetGroupBy,
  /** Narrow to one event type before grouping — the common first move. */
  type: z.string().min(1).optional(),
  since: z.string().min(1).optional(),
  until: z.string().min(1).optional(),
  /** Buckets returned, largest first. Bounded like every other spine read. */
  limit: z.number().int().positive().max(SCOPE_TABLE_PAGE_MAX).optional(),
});
export type EventFacetInput = z.infer<typeof eventFacetInput>;

/** One grouped value and how many events carried it. */
export const eventFacetBucket = z.object({
  /**
   * The value events were grouped under, as SQLite rendered it — the query casts
   * the extracted value to text so that the group key and this string are one
   * representation, never two that collapse into duplicate buckets.
   *
   * `null` is the EXTRACTION-NULL bucket. `json_extract` returns SQL NULL both
   * for a key the payload does not carry and for a key it carries with a JSON
   * `null` value, and nothing downstream can tell those apart — so read it as
   * "no value extracted", not as proof of absence. What it is NOT is an erased
   * payload: those never reach a bucket and are counted separately below.
   */
  value: z.string().nullable(),
  count: z.number().int().nonnegative(),
  /**
   * When this bucket last saw an event — `MAX(occurred_at)` over its rows.
   *
   * Recency is a different question from volume and neither answers the other: a
   * consumer with a large count that stopped three months ago is the failure a
   * count alone hides, and it is the one #1234 names ("a consumer that hasn't
   * fired in 30 days"). A count says something ran; only this says lately.
   *
   * Read it against the window the facet was given, not against all of history:
   * `since`/`until` bound the rows, and the outbox is a window in its own right.
   * `null` only for a bucket with no rows, which the grouping cannot produce —
   * it is nullable because the aggregate's type is, not because it is expected.
   */
  lastSeen: z.string().nullable(),
});
export type EventFacetBucket = z.infer<typeof eventFacetBucket>;

export const eventFacetResult = z.object({
  buckets: z.array(eventFacetBucket),
  /**
   * Events matching the filter whose PAYLOAD WAS ERASED, counted apart and never
   * folded into a null bucket (§5.3: a shred keeps the row and drops the content).
   * Grouping by a payload field over erased rows would otherwise report "no value"
   * for events that certainly had one — the reader would see a clean distribution
   * and never learn that part of it was redacted. Always 0 for an envelope
   * grouping, where erasure cannot affect the answer.
   */
  erased: z.number().int().nonnegative(),
  /**
   * Events matching the filter that were NOT grouped because they are classed as
   * personal data (#1762). A payload grouping buckets only events whose `piiClass`
   * is exactly `'none'`; every other event that still carries its payload is counted
   * here instead. Without it, grouping by `email` or `body` is one bucket per person
   * or per message — a personal-data search for anyone who can open the explorer.
   *
   * The classification is per event, not per field, so this withholds harmless
   * fields of a classified event too. It fails closed: a class the kernel does not
   * recognise is withheld, never grouped. Always 0 for an envelope grouping, where
   * the dimension is a kernel-stamped fact rather than payload content.
   *
   * For a payload grouping the three counts partition `total`: every matching event
   * is exactly one of grouped (classed `'none'`), `erased` (classed otherwise, payload
   * shredded) or `withheldPersonal` (classed otherwise, payload intact). So
   * `total = Σ bucket counts + erased + withheldPersonal` whenever `truncated` is
   * false; when it is true the bucket sum falls short by the tail not shown.
   *
   * Required. A vertical still running a kernel from before the rule omits it, and the
   * control plane normalizes that answer before relaying it: an envelope grouping gets 0,
   * and a payload grouping — which that kernel answered over personal data too — is
   * refused (see `withheldReason`). So every answer the control plane serves carries it.
   */
  withheldPersonal: z.number().int().nonnegative(),
  /**
   * Set only when `withheldPersonal` covers MORE than events classed as personal data,
   * and says why (#1762). `'vertical-predates-rule'`: the scope's data is held by a
   * vertical pushed before the rule, whose kernel groups personal data. The control
   * plane refuses to relay that grouping, so it answers with no buckets and every
   * event that was not erased counted in `withheldPersonal` — which then includes
   * events classed `'none'` too, since that kernel cannot tell them apart for us.
   * The partition above still holds. Absent on every other answer, and on an
   * envelope grouping, which an older kernel answers correctly.
   */
  withheldReason: z.literal('vertical-predates-rule').optional(),
  /**
   * Events matching the filter before grouping — the denominator. It includes the
   * erased and withheld events: they happened, whatever they said.
   */
  total: z.number().int().nonnegative(),
  /** True when `buckets` was cut at `limit`; the tail exists and is not shown. */
  truncated: z.boolean(),
});
export type EventFacetResult = z.infer<typeof eventFacetResult>;

// The hard ceiling on a console query's result — same order as a table page. The cap
// (with the single-statement rule) is also the time bound: there is no per-query
// timeout on either adapter, so "bounded rows out" is what keeps the read cheap.
export const SCOPE_QUERY_ROW_MAX = 200;

/**
 * What `queryScope` accepts: one read-only SQL statement (#219). Unlike
 * `readScopeTable` this IS user-supplied SQL, so the safety moves from "no SQL at
 * all" to statement-level enforcement — the kernel's `assertReadOnlyQuery` textual
 * gate plus each adapter's authoritative check (better-sqlite3's
 * `prepare().readonly`; a rolled-back transaction on the DO). Editing rows stays
 * out of scope forever: a write here would forge the spine.
 */
export const queryScopeInput = z.object({
  sql: z.string().min(1).max(10_000),
});
export type QueryScopeInput = z.infer<typeof queryScopeInput>;

/**
 * #4737: values bound to a read-only statement's `?` placeholders, for a caller that puts a value it
 * did not write into a statement (a staff read, from the query staff gave). Bound, so a value is
 * never read as SQL. At most 100, the parameters a Durable Object's SQLite takes in one statement.
 * The console's own routes take none.
 */
export const scopeQueryParams = z.array(z.union([z.string().max(10_000), z.number().finite(), z.null()])).max(100);
export type ScopeQueryParams = z.infer<typeof scopeQueryParams>;
/** What a host's read-only statement runs with: the console's input, and its bound values when a caller has some. */
export type BoundQueryScopeInput = QueryScopeInput & { params?: ScopeQueryParams };

/**
 * A bounded result of one read-only query. Positional rows aligned to `columns`
 * (JSON values, blob-as-null, like a table page); `truncated` is set when the
 * statement had more rows than SCOPE_QUERY_ROW_MAX — the cap is a ceiling, never
 * an error, so an over-broad SELECT still shows its first screenful.
 */
export const scopeQueryResult = z.object({
  columns: z.array(z.string()),
  rows: z.array(z.array(z.unknown())),
  truncated: z.boolean(),
});
export type ScopeQueryResult = z.infer<typeof scopeQueryResult>;

/**
 * One of a module table's own indexes or triggers, as `sqlite_master` holds it (#2820). Some are
 * invariants rather than speed: a partial unique index, an append-only trigger. A restore drops
 * the table and its migrations are journaled, so they never run again; the dump is what brings
 * them back. Kernel-derived objects (`_substrat_*`) are never carried: a load derives them again.
 */
export const scopeDumpObject = z.object({
  /**
   * `index`, `trigger`, `view` or `view trigger`. A string, not an enum, so a reader older than its exporter still parses
   * a dump that names another kind; a load skips that one and says so (`dumpObjectsPlan`).
   */
  type: z.string().min(1),
  name: z.string().min(1),
  /** The `CREATE INDEX` / `CREATE TRIGGER` statement from `sqlite_master`. */
  ddl: z.string().min(1),
});
export type ScopeDumpObject = z.infer<typeof scopeDumpObject>;

/**
 * A COMPLETE, byte-faithful dump of one scope's database — the deliberate opposite
 * of `readScopeTable` above (bounded, blob-as-null, "not a dump"). This is the whole
 * scope: every table, its DDL, and every row, so it can rebuild the scope elsewhere.
 *
 * It is the privileged primitive the preview/snapshot machinery is built on
 * (docs/architecture/preview-and-snapshots.md §3) — the source a fork or a local pull
 * reads. It KEEPS the `_substrat_*` spine (a fork must carry the event/migration
 * state) and drops only SQLite's own `sqlite_*` internals (auto-managed, and
 * `CREATE TABLE sqlite_*` is rejected on reload). Because it exfiltrates a whole
 * scope, it is staff/audited like every `HostAdmin` read, never a UI affordance.
 */
export const scopeDumpTable = z.object({
  /** Table name (a vertical table or a `_substrat_*` spine table). */
  name: z.string().min(1),
  /** The `CREATE TABLE` statement from `sqlite_master` — replayed to rebuild the schema. */
  ddl: z.string().min(1),
  /** Column order; each row in `rows` is a positional array aligned to it. */
  columns: z.array(z.string()),
  /**
   * Every row, as positional arrays. Cells are SQLite text/int/real/null; blobs are
   * bytes (never nulled as in a UI read) so the dump reloads faithfully. JSON carries those
   * as tags (`jsonTables`), which this reads back.
   */
  rows: scopeDumpRows,
  /**
   * The table's own indexes and triggers (#2820), put back after its rows. Absent from a dump
   * written before they were carried, which a load reads as "not known" and the restore's admin
   * row says so; `[]` is a table that has none. Never on a spine table.
   */
  objects: z.array(scopeDumpObject).optional(),
  /**
   * The kinds of object the exporter looked for when it wrote `objects` (`DUMP_OBJECT_KINDS`), so an
   * empty list from a source that holds none reads apart from one written before a kind was carried.
   * Absent from a dump written before views were carried: it looked for indexes and triggers only.
   * The scope's views are filed under its first module table by name, since a view is on no one table.
   */
  objectKinds: z.array(z.string()).optional(),
});
export type ScopeDumpTable = z.infer<typeof scopeDumpTable>;

/**
 * A table's fragment in a dump page (#2450): `ScopeDumpTable`, and on a page read under a capture
 * (`scopeDumpChanges`), each row's rowid at the source, aligned to `rows`, for a table read by
 * rowid, so its rows can later be replaced or deleted one by one. Only pages carry it; a whole
 * dump never does, and a reader that does not know it ignores it.
 */
export const scopeDumpPageTable = scopeDumpTable.extend({ rowids: z.array(z.number().int()).optional() });
export type ScopeDumpPageTable = z.infer<typeof scopeDumpPageTable>;

/**
 * A dump read in pages (#2450). A whole dump crosses a Durable Object RPC (32 MiB per message)
 * and an isolate (128 MB) as one value, so a scope past either cannot be carried whole. A page is
 * the same `ScopeDumpTable[]` shape, holding FRAGMENTS: a table's rows may be spread over several
 * pages, each fragment naming the table, its DDL and its columns again, and every table appears in
 * at least one page, empty or not, so its schema always travels. Concatenating the fragments of
 * one table, in page order, gives that table as the whole dump holds it.
 *
 * `next` is opaque: hand it back for the following page, `null` after the last. `loadStamp` and
 * `revision` are the store's as `exportDumpStamped` reads them. A reader compares `revision`
 * across pages: the pages are one consistent read only while it stays the same.
 *
 * `captured`: the page was read under the capture it was asked for (`scopeDumpChanges`), so the
 * reader may catch up on writes instead of comparing `revision`. A host that predates the echo
 * leaves it out, and its pages are read as plain ones.
 */
/** The largest `rows` a sampled copy takes (#3232): past it, a sample is not much cheaper than the scope. */
export const SCOPE_DUMP_SAMPLE_MAX_ROWS = 100_000;

/**
 * A sampled copy (#3232): what a preview fork copies instead of the whole scope. `rows` is asked
 * for: the newest `rows` rows of every table of the vertical's and its engines', among those whose
 * declared parents (`REFERENCES`) were copied, so children follow their parents. The spine follows
 * the rows: an event, attachment, grant or link naming a row the sample left behind is left behind
 * too, and everything else of the spine is copied whole.
 *
 * `floors` is the source's answer, minted with the copy's first page: per table, the rowid its
 * newest `rows` start at (`null`: fewer than that, so all of it), so every later page and change
 * batch reads the same sample however the scope moves meanwhile. A reader hands it back unchanged.
 */
export const scopeDumpSample = z.object({
  rows: z.number().int().min(1).max(SCOPE_DUMP_SAMPLE_MAX_ROWS),
  floors: z.record(z.string(), z.number().int().nullable()).optional(),
});
export type ScopeDumpSample = z.infer<typeof scopeDumpSample>;

export const scopeDumpPage = z.object({
  tables: z.array(scopeDumpPageTable),
  next: z.string().min(1).nullable(),
  loadStamp: z.string().min(1).nullable(),
  revision: z.string().min(1).nullable(),
  captured: z.literal(true).optional(),
  /**
   * The sample this page was read under (#3232), floors included: a page read without one, or by a
   * host that predates samples, leaves it out, and a reader that asked for one refuses such a page.
   */
  sample: scopeDumpSample.optional(),
  /** The text indexes this page's tables leave out, unreadable (absent when none, and from an older host). */
  unreadableIndexes: z.array(unreadableIndex).optional(),
});

/**
 * How many rows a copy of a scope would move (#3232), read before it starts: per table, and summed.
 * With `sample`, the rows of that sample. A table too large to count under a sample's filter in one
 * turn is counted on a probe of its rows and scaled (`estimated`); every other count is exact.
 */
export const scopeCopyEstimate = z.object({
  rows: z.number().int().nonnegative(),
  tables: z.array(z.object({ name: z.string().min(1), rows: z.number().int().nonnegative(), estimated: z.literal(true).optional() })),
  sample: scopeDumpSample.optional(),
  /** The text indexes the copy would leave out, unreadable (absent when none). */
  unreadableIndexes: z.array(unreadableIndex).optional(),
});
export type ScopeCopyEstimate = z.infer<typeof scopeCopyEstimate>;
export type ScopeDumpPage = z.infer<typeof scopeDumpPage>;

/**
 * How many bytes of cells one page holds, as the exporter estimates them (#2450). Well under the
 * 32 MiB RPC message, and small enough that its JSON over HTTP stays far inside an isolate's
 * memory. A single row larger than this rides in a page of its own.
 */
export const SCOPE_DUMP_PAGE_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Merge dump pages back into one dump (#2450): each table's fragments joined in page order, the
 * tables in the order they first appeared. For a destination that only takes a whole dump, so the
 * pages' `rowids` are left out.
 */
export function mergeDumpPages(pages: readonly (readonly ScopeDumpPageTable[])[]): ScopeDumpTable[] {
  const byName = new Map<string, ScopeDumpTable>();
  for (const page of pages) {
    for (const { rowids: _, ...fragment } of page) {
      const held = byName.get(fragment.name);
      // A loop, not `push(...rows)`: a spread of a large page overflows the stack.
      if (held) for (const row of fragment.rows) held.rows.push(row);
      else byName.set(fragment.name, { ...fragment, rows: [...fragment.rows] });
    }
  }
  return [...byName.values()];
}

/**
 * What changed in one table since a capture's pages read it (#2450). With `rowids`, the rows to
 * put in place (each by the rowid it has at the source) and the rowids to delete. Without them the
 * table is read by offset, has no rowid to name a row by, and `rows` replaces it whole.
 */
/**
 * The refusals a scope's capture answers (#2450), each a `precondition_failed` (412) whose message
 * holds one of these sentences: what a copier tells apart from any other precondition. `gone` and
 * `schemaMoved` mean the copy starts again; `expressionIndex`, that this source is copied at a
 * quiet moment instead. A source built before captures followed such an index answers it for every one;
 * a current one, only for an index whose expression it cannot match a row on.
 */
export const CAPTURE_REFUSALS = {
  gone: 'the copy\'s capture of this scope is gone (it ended, expired or a load replaced the store); start the copy again',
  schemaMoved: 'the scope\'s schema changed while it was copied (a migration ran, or a table was rebuilt); start the copy again',
  expressionIndex: 'a table with a unique index on an expression cannot be copied while it takes writes; copy it at a quiet moment',
  followBound: 'the copy\'s capture logged more rows than a copy following it may hold, so it ended; copy the scope frozen',
} as const;

export const scopeDumpChange =scopeDumpPageTable.extend({ deleted: z.array(z.number().int()) });
export type ScopeDumpChange = z.infer<typeof scopeDumpChange>;

/**
 * One batch of a capture's changes (#2450). A copy that pages a busy scope needs no quiet moment:
 * the source logs the rows written after its first page, and these batches carry them across until
 * none are left. `final` is the batch read in the same turn as the log ran empty; the capture ends
 * with it, and `revision` is the store's write revision at that moment, the one the copy is true at.
 */
export const scopeDumpChanges = z.object({
  tables: z.array(scopeDumpChange),
  final: z.boolean(),
  revision: z.string().min(1).nullable(),
  /**
   * The batch was asked with `follow` and the capture follows: it stays open after a `final` batch and is never cut.
   * Absent on a batch asked with `follow`: the source predates it, so its `final` ended the capture.
   */
  followed: z.literal(true).optional(),
  /**
   * Asked with `counts`: the rows a dump of the store moves, per table, read in the same turn as `revision`, so they
   * are the store's at that revision (a scope class move compares them with its load's before it holds the calls).
   */
  counts: z.array(z.object({ name: z.string(), rows: z.number().int().nonnegative() })).optional(),
  /**
   * Asked with `counts`, beside them: the scope's attachment text rows per status and the bytes indexed, at the same
   * revision. A move that follows the text compares it with its load's there, so its window reads no text. Absent
   * from a source built before it.
   */
  attachmentTextCensus: z
    .object({ byStatus: z.record(z.string(), z.number().int().nonnegative()), bodyBytes: z.number().int().nonnegative() })
    .optional(),
  /**
   * On a followed batch: each dumped AUTOINCREMENT table's counter (`sqlite_sequence`) at `revision`, which no dump
   * row carries. A round sets the load's to it, so ids the source has used and deleted are never handed out again.
   */
  sequences: z.array(z.object({ name: z.string(), seq: z.number().int() })).optional(),
  /**
   * On a followed batch: the scope's attachment text rows its capture logged as changed (scope-facets.md §6), apart
   * from `tables`, since no dump carries them. `rows` are the rows held now, each with its rowid; `deleted` the rowids
   * no longer held. A move that follows the text applies them to its load; absent from a source built before it.
   */
  attachmentText: z
    .object({
      rows: z.array(
        z.object({
          rid: z.number().int(),
          attachmentId: z.string(),
          status: z.enum(['pending', 'indexed', 'empty', 'unsupported', 'failed']),
          extractor: z.string().nullable(),
          body: z.string().nullable(),
          bodyBytes: z.number().int().nullable(),
          truncated: z.boolean(),
          detail: z.string().nullable(),
          updatedAt: z.string(),
          sha256: z.string().nullable().optional(),
        }),
      ),
      deleted: z.array(z.number().int()),
    })
    .optional(),
});
export type ScopeDumpChanges = z.infer<typeof scopeDumpChanges>;

/**
 * One scope store inside a dump (#2211). Opaque tables: they are not sealed per subject.
 *
 * `driver` was `kind` until K-53's rename. No hosted store ever ran, so no dump carries one; a
 * hand-made or local dump that still spells `kind` is refused with the rename named, never
 * loaded as a store without a driver.
 */
export const SCOPE_STORE_DUMP_KIND_RENAMED = 'a dump\'s stores[].kind was renamed driver: write { binding, driver, tables }';
export const scopeStoreDump = z.object({
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  driver: z.string().min(1),
  tables: z.array(scopeDumpTable),
  kind: z.never({ message: SCOPE_STORE_DUMP_KIND_RENAMED }).optional(),
});
export type ScopeStoreDump = z.infer<typeof scopeStoreDump>;

/** D-84: what was copied is the data of a plugin inside the scope `home`, at that version of the plugin, and the dump's `scopeId` is the plugin's own. */
export const pluginDataOf = z.object({ home: z.string().min(1), plugin: z.string().min(1), version: z.string().min(1) });

export const scopeDump = z.object({
  tenantId: z.string().min(1),
  scopeId: z.string().min(1),
  /** ISO 8601 capture time — the fork's `forked_at`. */
  capturedAt: z.string().min(1),
  tables: z.array(scopeDumpTable),
  /**
   * Scope stores captured with the scope (#2211). Defaulted so a dump from before
   * scope stores still loads, as a scope that had none.
   */
  stores: z.array(scopeStoreDump).default([]),
  /** The text indexes this dump leaves out, unreadable (absent when none, and from an older host). */
  unreadableIndexes: z.array(unreadableIndex).optional(),
  /** Of a plugin, and then no app's own data: nothing loads it into an app's scope. */
  inside: pluginDataOf.optional(),
});
/** A dump a caller reads back. `stores` is always present; the schema fills `[]`. */
export type ScopeDump = z.output<typeof scopeDump>;
/**
 * A dump a caller hands in. `stores` may be omitted — `z.output` requires it,
 * because `.default([])` fills the field on the way out, not on the way in.
 */
export type ScopeDumpInput = Omit<ScopeDump, 'stores'> & { stores?: ScopeStoreDump[] };

/** A dump that stays JSON: what a route answers when it hands one on, its tags as they are (`jsonTables`). */
const scopeDumpTableJson = scopeDumpTable.extend({ rows: scopeDumpRowsJson });
export const scopeDumpJson = scopeDump.extend({
  tables: z.array(scopeDumpTableJson),
  stores: z.array(scopeStoreDump.extend({ tables: z.array(scopeDumpTableJson) })).default([]),
});

/** What a masked copy writes where there is nothing honest to put: free text, national ids. */
export const MASKED_VALUE = '[masked]';

/** The table a masked export adds, so the file itself says it is masked. */
export const MASKED_DUMP_TABLE = 'substrat_masked_copy';

/**
 * A table rather than a field of the dump: it travels with the tables through everything that
 * carries them, a `.sqlite` pull and a client older than the mark included. A copy it is loaded
 * into keeps it, so a later export of that copy says so too. Not a `_substrat_` name: a host
 * refuses a spine table its kernel does not build, and an older one would refuse the whole file.
 */
export const MASKED_DUMP_MARKER: ScopeDumpTable = {
  name: MASKED_DUMP_TABLE,
  ddl: `CREATE TABLE ${MASKED_DUMP_TABLE} (masked INTEGER NOT NULL)`,
  columns: ['masked'],
  rows: [[1]],
};

/** Whether these tables carry the mark a masked export adds. */
export function isMarkedDump(tables: readonly Pick<ScopeDumpTable, 'name'>[]): boolean {
  return tables.some((table) => table.name.toLowerCase() === MASKED_DUMP_TABLE);
}

/**
 * Whether a dump's table is the platform's, so that a load asks the dump nothing about its indexes,
 * triggers and views: the kernel's, and the mark of a masked copy, which never has any.
 */
export function isPlatformDumpTable(name: string): boolean {
  return namesSpineTable(name) || name.toLowerCase() === MASKED_DUMP_TABLE;
}

/**
 * Whether these are a masked copy's tables. The mark says so. Without it the file's own word
 * decides (`said`, a dump's `masked`). A file with neither was written before both, and is one
 * only when every seat and link in it names `[masked]`: a live app restored from such a file and
 * given seats since still holds dead ones, and its own export goes back.
 */
export function isMaskedDump(
  tables: readonly Pick<ScopeDumpTable, 'name' | 'columns' | 'rows'>[],
  said?: unknown,
): boolean {
  if (isMarkedDump(tables)) return true;
  if (typeof said === 'boolean') return said;
  const subjects = tables.flatMap((table) => {
    const name = table.name.toLowerCase();
    const at = table.columns.indexOf('subject');
    const seats = name === '_substrat_tuples' || name === '_substrat_tenant_tuples';
    return seats && at >= 0 ? table.rows.map((row) => row[at]) : [];
  });
  return subjects.length > 0 && subjects.every((subject) => subject === MASKED_VALUE);
}

/** Why a masked copy does not replace a live app's data, at every door that would. */
export const MASKED_RESTORE_REFUSAL =
  'this file is a masked copy: names, addresses and free text in it are made up or blank, so it cannot ' +
  'replace the data in a live app. To put real data back, ask support, who can see what can be restored. ' +
  'A masked file loads into a preview, a named test environment or a local world. Nothing was changed.';

/** The same, for a backup taken of a copy that was loaded from a masked file. */
export const MASKED_BACKUP_REFUSAL =
  'this backup is of a masked copy: names, addresses and free text in it are made up or blank, so it cannot replace ' +
  'the data in a live app. Choose a backup taken of the app itself. Nothing was changed.';

/**
 * One stored scope BACKUP, as the list/reap surfaces report it (#493) — metadata about a
 * `scopeDump` the platform holds, never the dump itself, so listing a scope's copies is
 * cheap and hands out no bytes.
 *
 * A backup is what makes the terminal reap survivable: reaping wipes a scope's Durable
 * Object storage irreversibly, so the control plane stores a full-fidelity dump first and
 * records this shape's address on the admin-log entry. Deliberately NOT a snapshot fork —
 * a fork lives inside the vertical's own deployment, so it neither survives that
 * vertical's retirement nor stops counting as a live scope against it.
 *
 * Addressed by (tenantId, scopeId, capturedAt): the store's own key scheme stays private
 * to the store, so no caller builds a path into another tenant's copies.
 */
export const scopeBackup = z.object({
  tenantId: z.string().min(1),
  scopeId: z.string().min(1),
  /** The vertical the scope was bound to when the copy was taken, when it had one. */
  vertical: z.string().nullable(),
  /** ISO 8601 — the dump's own `capturedAt`, and this backup's address. */
  capturedAt: z.string().min(1),
  /** Serialized size in bytes — what tells a real copy from an empty one at a glance. */
  size: z.number().int().nonnegative(),
  /** Tables carried; zero means the copy is not restorable. */
  tables: z.number().int().nonnegative(),
  /** When the platform deletes this copy: a promote's safety copy (K-79) and every copy of a deleted scope (K-84) have one. */
  expiresAt: z.string().min(1).optional(),
  /**
   * The text indexes this copy leaves out because their content table is gone (names, the first ten;
   * the copy's own manifest names them all). Absent when it leaves none, and on a copy from before this.
   */
  unreadableIndexes: z.array(z.string().min(1)).max(10).optional(),
  /**
   * The scope's erasure epoch (`HostAdmin.scopeErasureEpoch`) read BEFORE the copy's first page. An erasure moves it after
   * the rows it changes, so a copy whose epoch equals the scope's now holds nobody erased since. Absent on a copy written
   * before the field, which therefore never counts as one.
   */
  erasureEpoch: z.number().int().nonnegative().optional(),
  inside: pluginDataOf.optional(),
});
export type ScopeBackup = z.infer<typeof scopeBackup>;

/**
 * A COMPLETE dump of the DIRECTORY — the platform's own database (#40), not a tenant's.
 *
 * The same table shape as a `scopeDump`, and deliberately so: both are the logical
 * row-dump of one SQLite database, so one reader, one writer, one wire shape. What
 * differs is what is inside and what losing it costs. A scope database holds one
 * customer's data and is protected by ~30-day DO point-in-time recovery; the directory
 * holds tenants, scopes, hostnames, verticals, identities and the admin log — the
 * mapping that makes every OTHER database addressable — and is unreconstructable from
 * them. `control-plane.md` puts it plainly: losing it is losing the platform, not
 * losing a cache.
 *
 * There is no (tenantId, scopeId) here because there is exactly ONE directory per
 * deployment. `capturedAt` is therefore the whole address of a copy.
 *
 * PITR already covers corruption INSIDE the account, which is why this exists on a
 * different axis: an off-DO copy is what survives a control-plane bug that deletes the
 * Durable Object outright. It does NOT survive loss of the Cloudflare account itself
 * while the store lives in that same account — see the honest scoping in
 * control-plane.md §4.9.
 */
export const directoryDump = z.object({
  /** ISO 8601 capture time — and, since there is only one directory, the copy's address. */
  capturedAt: z.string().min(1),
  tables: z.array(scopeDumpTable),
});
export type DirectoryDump = z.infer<typeof directoryDump>;

/**
 * How a directory copy carries the tables it can read by reference (#3325, D-78's interim). The
 * daily copy used to copy every table into a snapshot inside the directory first, one row written
 * per directory row whatever had changed. A table whose rows are only ever added (and at most
 * removed or redacted, never rewritten into something else) can instead be read live, up to the
 * rowid it held when the copy began:
 *
 * - `off` (the default): every table is copied into the snapshot, as before.
 * - `verify`: every table is still copied, and the last page compares each by-reference table's
 *   snapshot with what a by-reference read would hold now (`referenceCheck`). Nothing changes in
 *   the copy; this is the phase before the cut-over.
 * - `on`: the by-reference tables are not copied; their pages read the live table up to the
 *   horizon. A copy whose append-only table lost a row under the horizon is refused, not stored.
 */
export const directoryCopyByReference = z.enum(['off', 'verify', 'on']);
export type DirectoryCopyByReference = z.infer<typeof directoryCopyByReference>;

/** One by-reference table, as a `verify` copy found it on its last page (#3325). */
export const directoryCopyReferenceCheck = z.object({
  table: z.string().min(1),
  /** `append-only`: any difference is a fault. `log`: rows may leave by retention or drain, or be redacted. */
  kind: z.enum(['append-only', 'log']),
  /** Rows the snapshot holds. */
  snapshotRows: z.number().int().nonnegative(),
  /** Snapshot rows the live table no longer has. */
  missing: z.number().int().nonnegative(),
  /** Snapshot rows the live table holds with different cells, and how many per column. */
  changed: z.number().int().nonnegative(),
  changedColumns: z.record(z.string(), z.number().int().nonnegative()),
  /** Live rows at or under the horizon the snapshot does not have. */
  extra: z.number().int().nonnegative(),
  /** The table was rebuilt or altered since the snapshot, so nothing was compared. */
  ddlChanged: z.boolean(),
});
export type DirectoryCopyReferenceCheck = z.infer<typeof directoryCopyReferenceCheck>;

/**
 * One page of the directory's dump (#2868). A whole dump is every row of every table in one
 * value, which outgrew the directory's 128 MB isolate: a page holds about
 * `SCOPE_DUMP_PAGE_MAX_BYTES` of cells, in the same fragment shape as `scopeDumpPage` (a table's
 * rows may be spread over several pages, and every table appears in at least one), so
 * `mergeDumpPages` joins them. `capturedAt` is the first page's, on every page. `next` is opaque:
 * hand it back for the following page, `null` after the last.
 *
 * The pages are read in separate turns, from a snapshot the first page takes in one: every page
 * reads the directory as it stood then, whatever is written while they are read.
 */
export const directoryDumpPage = z.object({
  capturedAt: z.string().min(1),
  tables: z.array(scopeDumpTable),
  next: z.string().min(1).nullable(),
  /**
   * #3325: the first page's point-in-time-recovery bookmark, taken right after the copy's snapshot
   * committed, so the copy and a PITR rewind name the same instant. Null where the storage offers no
   * PITR (local dev, tests); absent on every page but the first, and from a host that predates it.
   */
  bookmark: z.string().min(1).nullable().optional(),
  /** #3325: on the last page of a `verify` copy, what a by-reference copy would have held instead. */
  referenceCheck: z.array(directoryCopyReferenceCheck).optional(),
  /** #3389: on the first page of an `on` copy, each table read by reference and the rows it held at the copy's instant. */
  referenceTables: z.array(z.object({ table: z.string().min(1), kind: z.enum(['append-only', 'log']), rows: z.number().int().nonnegative() })).optional(),
  /**
   * On the page of an `on` copy that reads a by-reference table to its end: how many of the rows it held at the
   * copy's instant the table still holds, counted in the same turn as that last read.
   */
  referenceRemaining: z.array(z.object({ table: z.string().min(1), rows: z.number().int().nonnegative() })).optional(),
});
export type DirectoryDumpPage = z.infer<typeof directoryDumpPage>;

/**
 * What a copy that read tables by reference holds of them (#3389). `expected` is the rows the table held at
 * the copy's instant (its horizon), `read` the rows the copy carries, `left` at least how many of the `expected` rows had
 * left the table (retention, a drain or a prune) when it had been read to its end. `left` is absent on a copy
 * stored before it was counted.
 */
export const directoryCopyReferenceTable = z.object({
  table: z.string().min(1),
  kind: z.enum(['append-only', 'log']),
  expected: z.number().int().nonnegative(),
  read: z.number().int().nonnegative(),
  left: z.number().int().nonnegative().optional(),
});
export type DirectoryCopyReferenceTable = z.infer<typeof directoryCopyReferenceTable>;

/**
 * The verdict a by-reference copy carries (#3389), stored with it: `whole` when every append-only table holds
 * exactly the rows it held at the copy's instant, and the copy holds of each log table no fewer rows than the
 * table still held when it had been read, and no more than it held at the start. Rows that left a log table during
 * the read are expected and counted (`left`). The check compares counts: a gap in the read no larger than the
 * number of rows that left after they were read is not seen. A copy that is not whole is refused, never stored as
 * one, so `problems` is for a copy a person reads about later.
 */
export const directoryCopyReferenceSummary = z.object({
  tables: z.array(directoryCopyReferenceTable),
  whole: z.boolean(),
  problems: z.array(z.string()),
});
export type DirectoryCopyReferenceSummary = z.infer<typeof directoryCopyReferenceSummary>;

/**
 * What one copy holds of one table: the rows its pages carry and the bytes they take in the stored pages (the
 * table's own JSON, without the page's frame). Counted while the copy is written, from the pages it stores anyway,
 * so a night's copy measures itself with no read of its own. Kept in the copy's manifest; a copy written before
 * it, or one resumed from a pause that carried none, has no sizes.
 */
export const directoryCopyTableSize = z.object({
  table: z.string().min(1),
  rows: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});
export type DirectoryCopyTableSize = z.infer<typeof directoryCopyTableSize>;

/**
 * What staff read to rely on the daily copy's by-reference read (#3389): whether the last copy that read by
 * reference was whole and when, whether a restore from it finds everything it refers to, and the faults filed
 * against it. `verdict` says it in one word; `note` says what a person does about it.
 *
 * - `whole`: the last copy by reference passed its counts (`directoryCopyReferenceSummary`; `note` says which).
 * - `not-whole`: it does not (`problems`).
 * - `none`: no stored copy was taken by reference (the switch is off, or has not yet run).
 * - `newest-not-by-reference`: the switch is on but the newest copy was taken the old way, so the last
 *   by-reference copy is older than the newest copy.
 */
export const directoryCopyReferenceReadout = z.object({
  /** The switch as this control plane reads it: `off`, `verify` or `on`. */
  mode: directoryCopyByReference,
  verdict: z.enum(['whole', 'not-whole', 'none', 'newest-not-by-reference']),
  /** The newest stored copy of either kind. */
  newestCapturedAt: z.string().min(1).nullable(),
  lastByReference: z
    .object({
      capturedAt: z.string().min(1),
      whole: z.boolean(),
      problems: z.array(z.string()),
      tables: z.array(directoryCopyReferenceTable),
      /** Whether a PITR rewind to this copy's instant was recorded; rewinds are possible for 30 days. */
      bookmark: z.boolean(),
    })
    .nullable(),
  /**
   * The newest copy's size per table, largest first, and whether each was read from the snapshot taken at the
   * copy's first page or by reference. Null when the newest copy carries no sizes (written before they were kept).
   */
  newestSizes: z
    .object({
      capturedAt: z.string().min(1),
      tables: z.array(directoryCopyTableSize.extend({ read: z.enum(['snapshot', 'reference']) })),
    })
    .nullable()
    .optional(),
  /** Faults filed against the by-reference read in the last seven days, newest first. */
  faults: z.array(z.object({ at: z.string().min(1), cause: z.string().nullable(), message: z.string() })),
  note: z.string(),
});
export type DirectoryCopyReferenceReadout = z.infer<typeof directoryCopyReferenceReadout>;

/**
 * One stored DIRECTORY backup, as the list surface reports it (#40) — metadata about a
 * `directoryDump` the platform holds, never the dump itself. The scope-level analogue is
 * `scopeBackup`; this one carries no tenant or scope because the directory is the thing
 * that knows about tenants and scopes.
 */
export const directoryBackup = z.object({
  /** ISO 8601 — the dump's own `capturedAt`, and this backup's address. */
  capturedAt: z.string().min(1),
  /** Serialized size in bytes — what tells a real copy from an empty one at a glance. */
  size: z.number().int().nonnegative(),
  /** Tables carried; zero means the copy is not restorable. */
  tables: z.number().int().nonnegative(),
  /**
   * #3325: the directory's PITR bookmark at the copy's instant, for a rewind of the live object
   * within Cloudflare's 30 days instead of a restore. Absent on a copy taken without PITR or before it.
   */
  bookmark: z.string().min(1).optional(),
  /** #3389: what the copy holds of the tables it read by reference. Absent on a copy that read none. */
  reference: directoryCopyReferenceSummary.optional(),
});
export type DirectoryBackup = z.infer<typeof directoryBackup>;

/**
 * ## Replaying a dump: a dump is untrusted input at every site that replays it
 *
 * A `ScopeDumpTable` names its own tables and columns and carries its own schema
 * text, and all three reach SQL as TEXT — a bind parameter can stand in for a value
 * but never for an identifier, and never for a `CREATE TABLE`. So the quoting used to
 * be the only thing in the way, and a crafted name walks straight out of it:
 *
 * ```
 * x") ; ATTACH DATABASE '/tmp/pwned.db' AS e; --
 * ```
 *
 * Three call sites replay a dump — the CLI's `scope pull`/`restore`, the SQLite
 * adapter's `loadDump`, and the two Durable Object paths (`scope-do`, `control-plane-do`).
 * The checks live HERE, beside the schema they judge, because the alternative is the
 * same security rule written three times and fixed in one of them. #1143.
 *
 * The rule is **refuse the backup**, not quote harder. Every table a substrat scope
 * holds is a plain word, so a name that is not one is corruption or an attack, and
 * neither is worth loading.
 */
export const SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Throw naming the offending identifier, or return it.
 *
 * Exported because a caller that reads names one at a time — walking `sqlite_master`
 * in a file it was handed, say — has to check each one at the point it interpolates
 * it, not as a batch afterwards.
 */
export function assertSqlIdentifier(name: string, what: string): string {
  if (!SQL_IDENTIFIER.test(name)) {
    throw new Error(
      `refusing this dump: ${what} ${JSON.stringify(name)} is not a plain SQL identifier ` +
        '(letters, digits and underscore, not starting with a digit). A scope dump whose ' +
        'names do not read like table names is corrupt or crafted — it is not loaded.',
    );
  }
  return name;
}

/** Every table and column name in a dump, checked before any of them reaches SQL. */
export function assertDumpIdentifiers(tables: { name: string; columns?: string[] }[]): void {
  const seen = new Set<string>();
  for (const t of tables) {
    assertSqlIdentifier(t.name, 'table name');
    // A dump lists each table once. A REPEATED name is how a crafted one hides: the
    // honest entry creates the table, and a second entry under the same name carries
    // the payload while every per-entry check still sees a table that exists.
    // Compared case-insensitively, because SQLite resolves table names that way —
    // `Users` and `users` are one table, so two entries would otherwise merge into
    // it. `sqlIdentifier` has already limited the name to ASCII, so lowercasing is
    // the same fold SQLite applies rather than an approximation of it.
    const key = t.name.toLowerCase();
    if (seen.has(key)) {
      throw new Error(
        `refusing this dump: table ${JSON.stringify(t.name)} is listed twice (SQLite resolves table ` +
          'names case-insensitively, so names differing only in case are one table). A scope dump names ' +
          'each of its tables once — a repeat is corrupt or crafted, and it is not loaded.',
      );
    }
    seen.add(key);
    // The same rule one level down: a column named twice makes the row insert name it twice,
    // and which cell lands would be SQLite's choice rather than the dump's. Case-folded, as
    // SQLite resolves column names that way too.
    const columns = new Set<string>();
    for (const c of t.columns ?? []) {
      assertSqlIdentifier(c, `column name in table ${JSON.stringify(t.name)}`);
      if (columns.has(c.toLowerCase())) {
        throw new Error(
          `refusing this dump: column ${JSON.stringify(c)} in table ${JSON.stringify(t.name)} is listed twice ` +
            '(SQLite resolves column names case-insensitively). A dumped table names each of its columns once, ' +
            'so the dump is not loaded.',
        );
      }
      columns.add(c.toLowerCase());
    }
  }
}

const CREATE_TABLE_HEAD =
  /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))\s*\(/i;

/**
 * Is there a SECOND statement in this text?
 *
 * A small SQL-aware scan rather than a `split(';')`: a `;` inside a string literal,
 * a quoted identifier or a comment is not a statement boundary, and treating one as
 * such would refuse honest schemas (a DEFAULT of `'a;b'` is legal). Only a top-level
 * `;` with something other than whitespace or comments after it counts.
 *
 * A table's DDL is a single `CREATE TABLE`, so there is deliberately no `BEGIN … END`
 * handling here — that belongs to triggers, which a dump's `ddl` field never carries.
 */
function hasTrailingStatement(sql: string): boolean {
  const n = sql.length;
  let i = 0;
  let ended = false;
  while (i < n) {
    const c = sql[i];
    const c2 = sql[i + 1];
    if (c === '-' && c2 === '-') {
      while (i < n && sql[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    // A string literal, or a quoted identifier. The closing mark doubles to escape
    // itself in all three of SQLite's quoting styles.
    if (c === "'" || c === '"' || c === '`') {
      i += 1;
      while (i < n) {
        if (sql[i] === c) {
          if (sql[i + 1] === c) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (c === '[') {
      while (i < n && sql[i] !== ']') i += 1;
      i += 1;
      continue;
    }
    if (c === ';') {
      ended = true;
      i += 1;
      continue;
    }
    // Anything that is not whitespace, after a top-level `;`, is a second statement.
    if (ended && !/\s/.test(c as string)) return true;
    i += 1;
  }
  return false;
}

/**
 * A dumped table's schema is exactly one `CREATE TABLE` for the name the dump
 * declared — checked BEFORE it runs, because a check that runs afterwards has
 * already let the statement happen.
 *
 * Both halves are load-bearing, and the second is the one that is easy to miss.
 * Executing a table's `ddl` runs EVERY statement the text contains — `db.exec` on
 * better-sqlite3 and `SqlStorage.exec` on a Durable Object both do — so
 * `CREATE TABLE x (id TEXT); ATTACH DATABASE '/tmp/out' AS e;` executed both halves
 * with two entirely plain identifiers, and nothing an identifier check adds would
 * have caught it. Pinning the head alone is not enough either: a trailing statement
 * rides in behind a perfectly honest `CREATE TABLE`.
 *
 * Refusing beats relying on the driver to compile only the first statement. That is
 * true of better-sqlite3's `prepare` and NOT true of a Durable Object, which has no
 * prepare step at all — so a rule that leaned on it would hold in the CLI and quietly
 * fail on the hosted path, which is the one that matters most.
 */
export function assertSingleCreateTable(ddl: string, name: string): void {
  const head = CREATE_TABLE_HEAD.exec(ddl);
  const creates = head ? (head[1] ?? head[2] ?? head[3] ?? head[4]) : undefined;
  if (creates !== name) {
    throw new Error(
      `refusing this dump: the schema given for table ${JSON.stringify(name)} does not begin with ` +
        `\`CREATE TABLE ${name} (\` — it begins ${JSON.stringify(ddl.slice(0, 60))}. A scope dump's schema ` +
        'and its own table list have to agree; one that does not is corrupt or crafted, and it is not loaded.',
    );
  }
  if (hasTrailingStatement(ddl)) {
    throw new Error(
      `refusing this dump: the schema given for table ${JSON.stringify(name)} carries more than one ` +
        'statement. A dumped table is one `CREATE TABLE`; anything appended to it would execute with ' +
        'the same privileges as the restore, so the dump is not loaded.',
    );
  }
}

/**
 * A replayed table's DDL names no `_substrat_*` table in a `REFERENCES` clause (#1898).
 *
 * A restore replays a vertical table's `CREATE TABLE` verbatim, so a dump declaring
 * `notes (t TEXT REFERENCES _substrat_tuples(subject))` made the spine a parent of the
 * vertical's rows. With foreign keys enforced, the kernel's own writes to that spine table
 * (a revoke, the restore's re-point, an outbox prune) then fail on them: the dump denies its
 * scope's spine. The same rule holds a module's own SQL (`assertNoSpineReference` in the
 * kernel). A spine table's DDL is exempt, because a loader builds the spine from its own DDL
 * and never replays the dump's; the name is compared without case, as SQLite compares it.
 */
function assertNoSpineParent(ddl: string, name: string): void {
  if (namesSpineTable(name)) return;
  const spine = referencedTables(ddl).filter(namesSpineTable);
  if (spine.length === 0) return;
  throw new Error(
    `refusing this dump: table ${JSON.stringify(name)} declares a foreign key to the platform spine ` +
      `(REFERENCES ${spine.join(', ')}). The kernel writes those tables itself, and an app's row ` +
      'depending on one would make those writes fail, so the dump is not loaded. Nothing was changed.',
  );
}

/**
 * Everything a dump must satisfy before any of it reaches SQL: its identifiers, one
 * `CREATE TABLE` per table, no foreign key from a replayed table to the spine, and no cell a
 * column cannot hold. The single
 * entry point a replay site calls, so a new one cannot pick up half the rules.
 */
export function assertReplayableDump(
  tables: ReplayableTable[],
  opts: { maxColumns?: number } = {},
): DumpObjectsPlan {
  assertDumpIdentifiers(tables);
  for (const t of tables) assertSingleCreateTable(t.ddl, t.name);
  for (const t of tables) assertNoSpineParent(t.ddl, t.name);
  assertStorableCells(tables);
  const objects = dumpObjectsPlan(tables);
  // #1811: a Durable Object cannot hold a table past its column cap, and no change to the replay
  // can help — the `CREATE TABLE` itself is refused. Said here, before any of it runs, so a
  // restore or fork onto one fails with a sentence instead of a bare SQLITE_ERROR partway
  // through. Only the replay onto a DO passes a limit: a node scope CAN hold such a table, and
  // a node restore of it stays accepted.
  const { maxColumns } = opts;
  if (maxColumns !== undefined) {
    for (const t of tables) {
      // `columns` is `SELECT *`, which lists a generated column; the only columns it leaves out
      // are a virtual table's hidden ones, and a virtual table is refused above (#1811 review).
      const width = t.columns?.length ?? 0;
      if (width > maxColumns) {
        throw new Error(
          `refusing this dump: table ${JSON.stringify(t.name)} has ${width} columns, and a Durable Object's ` +
            `SQLite holds at most ${maxColumns} per table, so it cannot be restored or forked onto the hosted ` +
            'adapter. Narrow the table (split it, or drop columns) at the source first. Nothing was changed.',
        );
      }
    }
  }
  return objects;
}

/** What `assertReplayableDump` judges: a dumped table, its rows where they are at hand (a list, not a reader of them). */
export type ReplayableTable = { name: string; ddl: string; columns?: string[]; rows?: unknown; objects?: ScopeDumpObject[]; objectKinds?: string[] };

/**
 * ## A module's own invariants come back with a restore (#2820)
 *
 * What a load does with the indexes and triggers a dump carries: `replay` is put back after the
 * rows, in dump order; `skipped` names what was left out; `carried` counts what the dump held,
 * `null` for a dump written before objects were carried.
 *
 * **Refused**, the whole dump, before any of it is replayed: an object filed under a platform
 * table, one with a reserved name, and DDL that is not exactly one statement of the shape a dump
 * carries for the table it is filed under. An index is `CREATE [UNIQUE] INDEX <name> ON <table> (…)
 * [WHERE …]`. A trigger is `CREATE TRIGGER <name> [BEFORE|AFTER] INSERT|DELETE|UPDATE [OF …] ON
 * <table> [FOR EACH ROW] [WHEN …] BEGIN … END`, each body statement one SQLite allows there.
 *
 * **Skipped**, and named, so a restore stays possible whatever a module wrote: a kind this reader
 * does not know, a name that is not a plain identifier or that another table or object in the dump
 * already has, DDL with characters outside ASCII that are not quoted, and every trigger but a guard.
 * A guard is a trigger whose `WHEN` reads no other row and whose every body statement is
 * `SELECT RAISE(ABORT|FAIL|ROLLBACK, '<literal>') [WHERE …]` or
 * `SELECT CASE WHEN … THEN RAISE(ABORT|FAIL|ROLLBACK, '<literal>') END [WHERE …]`, reading no other
 * row either: the append-only and refusal shape that holds an invariant.
 */
export interface DumpObjectsPlan {
  readonly replay: readonly (ScopeDumpObject & { table: string })[];
  readonly skipped: readonly string[];
  readonly carried: number | null;
  /** Whether the dump says it looked for views (`objectKinds`): without it, it names none whether the scope held any or not. */
  readonly viewsKnown: boolean;
}

/** Object names a dump never carries: the kernel's, SQLite's, and a runtime's own. */
function isReservedObjectName(name: string): boolean {
  const lower = name.toLowerCase();
  return namesSpineTable(lower) || lower.startsWith('sqlite_') || isRuntimeTable(lower);
}

/**
 * A trigger on a view (`INSTEAD OF …`), as a dump files it: beside the views, and never as a `trigger`, which is
 * judged as one on the table it is filed under. No reader puts this kind back, so each skips it by name.
 */
const VIEW_TRIGGER_KIND = 'view trigger';

/** The kinds of object an exporter looks for and files under a dump's tables, written as `objectKinds`. */
export const DUMP_OBJECT_KINDS: readonly string[] = ['index', 'trigger', 'view'];

/**
 * The read an exporter runs against `sqlite_master` (#2820), and `dumpObjectsOf` what it keeps of
 * the rows: each module table's own indexes and triggers, and the scope's views with the triggers on them, filed
 * under its first module table by name. The tables are read only to find that one. An autoindex has no `sql`
 * and is SQLite's to rebuild; a spine table's come from the kernel's DDL, so a spine table carries
 * no `objects`.
 */
export const DUMP_OBJECTS_QUERY = `SELECT type, name, tbl_name, sql FROM sqlite_master
  WHERE type IN ('table', 'index', 'trigger', 'view') AND sql IS NOT NULL ORDER BY name`;
export type DumpObjectRow = { type: string; name: string; tbl_name: string; sql: string };

/**
 * A dumped table's `objects` field and the kinds it looked for, by table name: `[]` for a module table with none.
 * `carried` names the tables the dump carries: the views go under the first of them, never under a table the dump
 * leaves out (an app's text index whose content table is gone), which would lose them without a word.
 */
export function dumpObjectsOf(
  rows: readonly DumpObjectRow[],
  carried?: Iterable<string>,
): (table: string) => { objects?: ScopeDumpObject[]; objectKinds?: string[] } {
  const byTable = new Map<string, ScopeDumpObject[]>();
  const views: ScopeDumpObject[] = [];
  const viewTriggers: ScopeDumpObject[] = [];
  const tables: string[] = [];
  const viewNames = new Set(rows.filter((r) => r.type === 'view').map((r) => r.name.toLowerCase()));
  for (const { type, name, tbl_name, sql } of rows) {
    if (isReservedObjectName(name) || isReservedObjectName(tbl_name)) continue;
    if (type === 'table') tables.push(name.toLowerCase());
    else if (type === 'view') views.push({ type, name, ddl: sql });
    else if (type === 'trigger' && viewNames.has(tbl_name.toLowerCase())) viewTriggers.push({ type: VIEW_TRIGGER_KIND, name, ddl: sql });
    else if (type === 'index' || type === 'trigger') {
      const key = tbl_name.toLowerCase();
      byTable.set(key, [...(byTable.get(key) ?? []), { type, name, ddl: sql }]);
    }
  }
  const kept = carried === undefined ? undefined : new Set([...carried].map((n) => n.toLowerCase()));
  const host = tables.filter((t) => kept === undefined || kept.has(t)).sort()[0];
  return (table) => {
    if (namesSpineTable(table)) return {};
    const key = table.toLowerCase();
    return { objects: [...(byTable.get(key) ?? []), ...(key === host ? [...views, ...viewTriggers] : [])], objectKinds: [...DUMP_OBJECT_KINDS] };
  };
}

/** Judge every object a dump carries; throws on the first one that must refuse the dump. */
export function dumpObjectsPlan(tables: readonly ReplayableTable[]): DumpObjectsPlan {
  // Judged per table: a table without `objects` is one whose objects are not known (a dump from
  // before them, or a table added to an export by hand, as a targeted repair supplies it), and a
  // restore puts none back for it, as it did before. `[]` is a table that has none.
  const names = new Set(tables.map((t) => t.name.toLowerCase()));
  const replay: (ScopeDumpObject & { table: string })[] = [];
  const views: (ScopeDumpObject & { table: string })[] = [];
  const skipped: string[] = [];
  let carried: number | null = null;
  for (const t of tables) {
    if (t.objects === undefined) continue;
    carried = (carried ?? 0) + t.objects.length;
    for (const o of t.objects) {
      if (objectVerdict(o, t.name, names) === 'replay') (o.type === 'view' ? views : replay).push({ ...o, table: t.name });
      else skipped.push(o.name);
    }
  }
  // Views last, after every table, row, index and trigger: SQLite does not resolve what a view reads
  // until it is used, so their order among themselves does not matter, and each is read once made.
  // Asked of every module table: a dump (or a stage) whose tables say it both ways has not said it.
  const modules = tables.filter((t) => !isPlatformDumpTable(t.name));
  const viewsKnown = modules.length > 0 && modules.every((t) => t.objectKinds?.includes('view') === true);
  return { replay: [...replay, ...views], skipped, carried, viewsKnown };
}

/**
 * What a restore's admin row records about the objects its load judged (#2820), and what a load
 * answers with. An answer without it (a host or deployment from before objects) put none back:
 * `MODULE_OBJECTS_NOT_CARRIED`.
 */
export const moduleObjectsRecord = z.object({
  carried: z.union([z.number().int().nonnegative(), z.literal('not carried')]),
  skipped: z.array(z.string()),
});
export type ModuleObjectsRecord = z.infer<typeof moduleObjectsRecord>;
export const MODULE_OBJECTS_NOT_CARRIED: ModuleObjectsRecord = { carried: 'not carried', skipped: [] };

export function dumpObjectsAudit(plan: DumpObjectsPlan): ModuleObjectsRecord {
  return { carried: plan.carried ?? 'not carried', skipped: [...plan.skipped] };
}

/**
 * Put a plan's objects back, inside the load's transaction, after the rows. A unique index the
 * dump's own rows break is refused in a sentence, and so is a view that reads what the load does
 * not hold (each is read once all are made); the load rolls back with it.
 *
 * `leaveOutUnreadableViews`: a person gave a reason to load past a loss (`acceptSchemaLoss`). A view
 * that reads what the load does not hold (one already broken at the source, over a table dropped
 * there) is then dropped again and named in the answer, for the load's admin row, rather than
 * refusing the load.
 */
export function replayDumpObjects(plan: DumpObjectsPlan, run: (ddl: string) => void, opts: { readonly leaveOutUnreadableViews?: boolean } = {}): string[] {
  const leftOut: string[] = [];
  const failed = (o: ScopeDumpObject & { table: string }, e: unknown, over: string): never => {
    throw new Error(
      `refusing this dump: the ${o.type} ${JSON.stringify(o.name)}${o.type === 'view' ? '' : ` on table ${JSON.stringify(o.table)}`} could not be put ` +
        `back ${over} (${e instanceof Error ? e.message : String(e)}). Nothing was changed.`,
    );
  };
  for (const o of plan.replay) {
    try {
      run(o.ddl);
    } catch (e) {
      failed(o, e, "over the dump's own rows");
    }
  }
  for (const o of plan.replay) {
    if (o.type !== 'view') continue;
    try {
      run(`SELECT * FROM "${o.name}" LIMIT 0`);
    } catch (e) {
      if (!opts.leaveOutUnreadableViews) failed(o, e, 'over the tables the load holds');
      run(`DROP VIEW IF EXISTS "${o.name}"`);
      leftOut.push(o.name);
    }
  }
  return leftOut;
}

const RAISE_ACTIONS = new Set(['abort', 'fail', 'rollback']);
const TRIGGER_BODY_VERBS = new Set(['select', 'insert', 'update', 'delete', 'replace', 'with', 'values']);

function objectVerdict(o: ScopeDumpObject, table: string, names: Set<string>): 'replay' | 'skip' {
  const refuse = (why: string): never => {
    throw new Error(
      `refusing this dump: the ${o.type} ${JSON.stringify(o.name)} on table ${JSON.stringify(table)} ${why}. ` +
        'A dumped index, trigger or view is one statement on its own module table; one that is not is corrupt or ' +
        'crafted, and the dump is not loaded. Nothing was changed.',
    );
  };
  if (namesSpineTable(table)) refuse('is filed under a platform table, whose indexes and triggers the kernel builds');
  if (isReservedObjectName(o.name)) refuse('has a reserved name');
  // Not judged further, and never run: a kind this reader does not know, a name it would not read
  // back out of its own export, or text its tokenizer would read differently from SQLite.
  if ((o.type !== 'index' && o.type !== 'trigger' && o.type !== 'view') || !SQL_IDENTIFIER.test(o.name) || hasBareNonAscii(o.ddl)) return 'skip';

  const tokens = tokenizeSql(o.ddl, { punctuation: true });
  while (tokens.length && isPunct(tokens[tokens.length - 1], ';')) tokens.pop();
  let i = 0;
  const kw = (word: string): boolean => {
    if (!isWord(tokens[i], word)) return false;
    i += 1;
    return true;
  };
  const expect = (word: string): void => {
    if (!kw(word)) refuse(`does not read as \`CREATE ${o.type.toUpperCase()}\` in the shape a dump carries`);
  };
  // A name as written, or, where SQLite's grammar takes one (`main`), qualified with `main.`,
  // which SQLite keeps as written: an index's or a trigger's own name, and a trigger's table.
  const named = (want: string, what: string, qualifiable: boolean): void => {
    const parts = tokens[i]?.punct ? undefined : tokens[i]?.parts;
    const [schema, name] = parts?.length === 2 && qualifiable ? parts : [undefined, parts?.length === 1 ? parts[0] : undefined];
    if (name?.toLowerCase() !== want.toLowerCase() || (schema !== undefined && schema.toLowerCase() !== 'main')) {
      refuse(`names another ${what} in its own text`);
    }
    i += 1;
  };
  expect('create');
  if (o.type === 'index') kw('unique');
  expect(o.type);
  if (kw('if')) {
    expect('not');
    expect('exists');
  }
  named(o.name, 'name', true);
  let guard = true;
  if (o.type === 'view') {
    // `[(columns)] AS SELECT | WITH | VALUES …`, one statement: a view reads and never writes.
    if (isPunct(tokens[i], '(')) {
      const close = tokens.findIndex((t, k) => k > i && isPunct(t, ')'));
      if (close < 0) refuse('has an unclosed column list');
      i = close + 1;
    }
    expect('as');
    if (!['select', 'with', 'values'].some((w) => isWord(tokens[i], w))) refuse('is not a SELECT');
    if (tokens.some((t) => isPunct(t, ';'))) refuse('carries more than one statement');
  } else if (o.type === 'index') {
    expect('on');
    named(table, 'table', false);
    if (!isPunct(tokens[i], '(')) refuse('has no column list');
    if (tokens.some((t) => isPunct(t, ';'))) refuse('carries more than one statement');
  } else {
    if (!kw('before')) kw('after');
    if (kw('update')) {
      // `UPDATE OF a, b`: past each column name and the comma after it.
      if (kw('of')) for (i += 1; isPunct(tokens[i], ','); i += 2);
    } else if (!kw('insert') && !kw('delete')) refuse('fires on no INSERT, UPDATE or DELETE');
    expect('on');
    named(table, 'table', true);
    if (kw('for')) {
      expect('each');
      expect('row');
    }
    const begin = tokens.findIndex((t, k) => k >= i && isWord(t, 'begin'));
    if (begin < 0 || !isWord(tokens[tokens.length - 1], 'end')) refuse('does not end with the END of its one BEGIN … END body');
    const when = tokens.slice(i, begin);
    if (when.some((t) => isPunct(t, ';'))) refuse('carries more than one statement');
    const statements: SqlToken[][] = [[]];
    for (const t of tokens.slice(begin + 1, -1)) {
      if (isPunct(t, ';')) statements.push([]);
      else statements[statements.length - 1]!.push(t);
    }
    // Every body statement ends in `;`, so what follows the last one is empty.
    if (statements.pop()!.length !== 0 || statements.length === 0) refuse('has a body SQLite would not accept');
    for (const s of statements) {
      if (!TRIGGER_BODY_VERBS.has(s[0] && !s[0].quoted && !s[0].punct ? s[0].text.toLowerCase() : '')) refuse('carries more than one statement');
    }
    guard = !readsRows(when) && statements.every(isGuard);
  }
  if (!guard || names.has(o.name.toLowerCase())) return 'skip';
  names.add(o.name.toLowerCase());
  return 'replay';
}

/**
 * `SELECT RAISE(<action>, '<literal>') [WHERE …]`, or the same RAISE as the one result of
 * `SELECT CASE WHEN … THEN … END [WHERE …]`, reading no other row: refuses, writes nothing.
 */
function isGuard(s: readonly SqlToken[]): boolean {
  if (!isWord(s[0], 'select') || readsRows(s.slice(1))) return false;
  let k = 1;
  if (isWord(s[1], 'case') && isWord(s[2], 'when')) {
    k = s.findIndex((t) => isWord(t, 'then')) + 1;
    if (k === 0) return false;
  }
  k = raiseEnd(s, k);
  if (k < 0) return false;
  if (isWord(s[1], 'case')) {
    if (!isWord(s[k], 'end')) return false;
    k += 1;
  }
  return k === s.length || isWord(s[k], 'where');
}

/** Past `RAISE(ABORT|FAIL|ROLLBACK, '<one string literal>')` at `k`, or -1. */
function raiseEnd(s: readonly SqlToken[], k: number): number {
  const action = s[k + 2];
  const ok =
    isWord(s[k], 'raise') && isPunct(s[k + 1], '(') && !!action && !action.quoted && !action.punct &&
    RAISE_ACTIONS.has(action.text.toLowerCase()) && isPunct(s[k + 3], ',') && s[k + 4]?.quote === "'" && isPunct(s[k + 5], ')');
  return ok ? k + 6 : -1;
}

/**
 * A read of rows beyond the one the trigger fired for: a subquery, a CTE, an IN over a table. A FROM
 * needs no rule of its own: in a guard it can only follow a SELECT, or a RAISE whose shape ends it.
 */
function readsRows(tokens: readonly SqlToken[]): boolean {
  return tokens.some((t, k) => isWord(t, 'select') || isWord(t, 'with') || (isWord(t, 'in') && !isPunct(tokens[k + 1], '(')));
}

/**
 * A character outside ASCII that is not inside a string, a quoted name or a comment. SQLite reads
 * one as part of an identifier, and the shared tokenizer does not, so such text is never judged.
 */
function hasBareNonAscii(sql: string): boolean {
  for (let i = 0; i < sql.length; i += 1) {
    const c = sql[i]!;
    if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
    } else if (c === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 1;
    } else if (c === "'" || c === '"' || c === '`' || c === '[') {
      const close = c === '[' ? ']' : c;
      for (i += 1; i < sql.length && sql[i] !== close; i += 1);
    } else if (c.charCodeAt(0) > 0x7f) {
      return true;
    }
  }
  return false;
}

function isWord(t: SqlToken | undefined, word: string): boolean {
  return !!t && !t.quoted && !t.punct && t.text.toLowerCase() === word;
}

function isPunct(t: SqlToken | undefined, p: string): boolean {
  return !!t?.punct && t.text === p;
}
