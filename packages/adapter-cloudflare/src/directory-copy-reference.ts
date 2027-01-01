/**
 * The directory tables a daily copy can carry by reference (#3325, D-78's interim until the
 * per-tenant export of the tenant-scale RFC's step 3).
 *
 * The copy's first page used to copy every directory table into a snapshot inside the directory
 * (#2868), so that pages read in later turns all read one instant. That wrote one row per directory
 * row every day, whatever had changed: 44 % of the directory's rows written, and twice its bytes
 * while a copy ran. Most of it was five of these tables; once they were read by reference, four of five rows left
 * were the cost days.
 *
 * A table here is read live instead, up to the largest rowid it held when the copy began (its
 * horizon). That is the same instant the snapshot gives, as long as nothing changes a row under the
 * horizon, so each table states what can, and the copy holds it to that:
 *
 * - `append-only`: rows are added and never rewritten. A row may be removed (a version's migrations
 *   when its vertical is deleted or the version is split again), and that is caught: a copy whose
 *   table holds fewer rows under the horizon at the end of its read than at the start is refused,
 *   and the next pass takes a new one. No writer may UPDATE, REPLACE or upsert one; the adapter's
 *   suite scans every source for it (`directory-copy-by-reference.test.ts`).
 * - `log`: rows are added, and leave or change only in ways a restore does not need undone. Each
 *   entry says which, and where a row that left still is. When the table has been read to its end, the rows
 *   it still holds under the horizon are counted (`referenceRemaining`), and a copy that carries fewer is refused,
 *   however many rows a prune took meanwhile. It is a count: a gap no larger than the number of rows that left
 *   after they were read is not seen. A table that any prune can name is a `log`, never
 *   `append-only`: `directory-copy-by-reference.test.ts` holds the registry to the tables the lake ships
 *   and to the retention windows, so a prune added later cannot leave a table here claiming otherwise.
 *
 * A `log` table whose writer deletes rows and writes them again is held to more: the new rows may take the same
 * rowids in another order, which the count cannot see. Such a writer marks the open copy in its own transaction
 * (`markReferenceReplaced`), and a copy that had not read the table to its end is refused. Only the cost days have one.
 *
 * Every row a by-reference read carries was in the table at the copy's instant; a row inserted
 * later sits above the horizon and is not read. A deploy that alters or rebuilds one of these
 * tables between two pages changes its DDL, and the copy is refused rather than read across it.
 *
 * What a restore from a copy brings back: every row these tables held when the copy was read, and not
 * what had already left the directory. That is the drained access-log rows (in R2, `access-log/`), ledger rows
 * past their retention (gone by policy) and, once the K-70 window prune of the admin log is on, the admin-log
 * rows older than its window: those are in the lake only (`docs/architecture/directory-lake-archive.md`), and
 * a person restoring reads them there. The prune is off everywhere today, so today nothing is left out; the
 * copy is only no longer written twice. Where a tenant's archive key is gone after its deletion, its pruned
 * rows cannot be opened once the copies holding them have aged out: an open decision for the owner, which
 * stands before any prune is switched on (`docs/architecture/control-plane.md`, the directory copy). The tenant-scale RFC's step 2 ships these logs to the lake; a table
 * it starts pruning stays `log`, and the admin log, which a window now prunes, is a `log` for
 * that reason: left append-only, every copy a prune overlaps is refused by the count.
 */

export type DirectoryReferenceKind = 'append-only' | 'log';

export interface DirectoryReferenceTable {
  kind: DirectoryReferenceKind;
  /** What may change under the horizon while a copy is read, and why the copy is still right. */
  why: string;
  /**
   * `log` only: the source files allowed to write a literal `UPDATE`, `REPLACE INTO`, upsert or `DELETE FROM` of this
   * table. Empty or absent means none: the only code that may delete from such a table is the prune, which names its
   * table at run time (`directory-lake.ts`), and subject erasure, which does the same. `directory-copy-by-reference.test.ts`
   * scans every source for a literal statement outside this list, so a new writer is red until it is named here.
   */
  rewrittenBy?: readonly string[];
}

export const DIRECTORY_COPY_BY_REFERENCE: Readonly<Record<string, DirectoryReferenceTable>> = {
  _substrat_admin_log: {
    kind: 'log',
    why:
      'The compliance witness of every change: inserted by recordAdmin, never updated. Rows leave it only through ' +
      "the K-70 prune (`DIRECTORY_LAKE_PRUNE` naming `admin_log`, `DIRECTORY_LAKE_ADMIN_WINDOW_DAYS`), which deletes a " +
      "row only once the lake holds its sealed archive. A copy taken after a prune therefore lacks the pruned rows: " +
      'they are in the lake (`docs/architecture/directory-lake-archive.md`), and a restore from the copy alone has ' +
      'only the rows the window kept. It was declared append-only until the prune was written, and a copy a prune ' +
      'overlapped was refused for it.',
  },
  vertical_version_migrations: {
    kind: 'append-only',
    why:
      "A version's migration rows, written once when it is stored or split. They are deleted only with " +
      'their app, or replaced when a version is split again; either during a copy refuses it.',
  },
  _substrat_access_log: {
    kind: 'log',
    rewrittenBy: ['control-plane-do.ts'],
    why:
      'Staff reads (K-24). A row is deleted only after its own batch is in R2 (`access-log/`).',
  },
  _substrat_ops_failures: {
    kind: 'log',
    why:
      'Failures, kept 90 days: a row leaves only by that retention, and its text changes only by ' +
      "subject erasure, which a copy is right to carry (the snapshot carried the unerased text instead).",
  },
  _substrat_sweep_runs: {
    kind: 'log',
    rewrittenBy: ['directory-tenant-ledgers.ts'],
    why:
      'One row per unit outcome, kept 14 days: inserted (OR IGNORE), and a scope\'s liveness pulse is moved on in ' +
      'place while it is the scope\'s newest schedule row. The move changes `at` and nothing else (never the id or ' +
      'the rowid, which the lake and the copy key on, nor the unit or the tenant), so a copy that reads the row ' +
      'before or after a move carries the earlier or the later time, and a restore of either is a true record: a ' +
      'pulse at some time. A new copy reads every table from its first row again. Rows leave only by that ' +
      'retention, and their error text changes only by subject erasure.',
  },
  _substrat_cost_days: {
    kind: 'log',
    rewrittenBy: ['cost-rollup.ts'],
    why:
      "The platform's cost per day and object. A read day's numbers are never written again. What changes in place, at " +
      'any age, is whom a row is attributed to, when its object or its script is recorded (the suite holds the ' +
      'rollup to those columns): the copy may carry a row before or after that, and recording the object again after ' +
      "a restore attributes what is left. A day's rows are replaced only when the day is first read, over the script count an " +
      'earlier pass took. A copy still reading the table then is refused (`markReferenceReplaced`): the new rows may take ' +
      'the old ones\' rowids in another order. One that had read it holds the count, and the day unread, as the ledger ' +
      '(`_substrat_cost_day_reads`) in its snapshot says, so the day is read again after a restore. Rows leave by a retention or the lake ' +
      "window prune, both off unless configured.",
  },
};

/** A column name as an SQL identifier. The names are the directory's own, read from its schema. */
export const quoteIdent = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/**
 * The `verify` comparison of one table's snapshot (`copy`, its rows keyed by the source rowid,
 * cells in neutral columns `c0…`) against the live table: one row of `snapshotRows`, `missing`,
 * `changed` and `d<i>` (rows whose column `i` differs). A join on rowid, so the live table is read by
 * lookup and nothing is sorted into a temporary table.
 */
export function referenceCompareSql(copy: string, table: string, columns: readonly string[]): string {
  const differs = columns.map((col, i) => `c.c${i} IS NOT t.${quoteIdent(col)}`);
  const perColumn = differs.map((d, i) => `coalesce(SUM(t.rowid IS NOT NULL AND ${d}), 0) AS d${i}`);
  return (
    `SELECT count(*) AS snapshotRows, coalesce(SUM(t.rowid IS NULL), 0) AS missing, ` +
    `coalesce(SUM(t.rowid IS NOT NULL AND (${differs.join(' OR ') || '0'})), 0) AS changed` +
    (perColumn.length ? `, ${perColumn.join(', ')}` : '') +
    ` FROM ${quoteIdent(copy)} c LEFT JOIN ${quoteIdent(table)} t ON t.rowid = c.rowid`
  );
}

/** Live rows at or under the horizon (`?`) that the snapshot `copy` does not hold. */
export const referenceExtraSql = (copy: string, table: string): string =>
  `SELECT count(*) AS n FROM ${quoteIdent(table)} t WHERE t.rowid <= ? ` +
  `AND NOT EXISTS (SELECT 1 FROM ${quoteIdent(copy)} c WHERE c.rowid = t.rowid)`;
