/**
 * A load ends with everything its source had, and a source that cannot say what it had is refused.
 *
 * A load (a restore, an import, a fork, a store move) drops every table and builds them again from
 * the dump, putting back the indexes and triggers each table carries (`dumpObjectsPlan`). This is
 * judged BEFORE the first drop, from the dump alone, so both hosts run the same rule and none runs a
 * migration to judge it:
 *
 * - a module table the dump carries with no word about its objects (`objects` absent, a dump written
 *   before they were carried) is refused: nothing says what it had. `[]` is a table that has none.
 * - an object the dump names and the load cannot put back (`plan.skipped`) is refused, by name.
 *
 * A person can load anyway with `acceptSchemaLoss` and a reason, recorded in the admin row. What the
 * scope held before and the dump does not name (`lacking`) refuses nothing, since a backup older than
 * the last push is a legitimate source and the next migration pass makes what is newer; it is recorded
 * in the load's admin row, so a source that was already short shows. Kernel objects (`_substrat_*`)
 * are `repairDerivedObjects`' to keep, and not judged.
 */
import { namesSpineTable, referencedTables, substratError, type DumpObjectRow, type DumpObjectsPlan, type ReplayableTable } from '@substrat-run/contracts';
import { compareSchemaObjects, type SchemaFinding } from './schema-objects.js';

export interface LoadSchemaLoss {
  /** Module tables the dump carries with no word about their objects. */
  readonly unknown: readonly string[];
  /** Objects the dump names that the load cannot put back. */
  readonly skipped: readonly string[];
  /** What the scope held before that the load's end would not hold. Recorded, never refused. */
  readonly lacking: readonly SchemaFinding[];
}

/** What a person loading anyway says, recorded with the load in the admin log. Never a default. */
export interface AcceptSchemaLoss {
  readonly reason: string;
}

/** A virtual table and the shadow tables SQLite keeps for it: rows a load rebuilds or names (`unreadableIndexes`). */
function virtualTableNames(rows: readonly DumpObjectRow[]): Set<string> {
  const names = new Set<string>();
  for (const r of rows) {
    if (r.type !== 'table' || !/^\s*create\s+virtual\s+table\b/i.test(r.sql)) continue;
    const base = r.name.toLowerCase();
    for (const suffix of ['', '_config', '_data', '_docsize', '_idx', '_content']) names.add(base + suffix);
  }
  return names;
}

export function loadSchemaLoss(input: {
  /** `SCHEMA_OBJECTS_QUERY` over the scope, read before the load drops anything. */
  readonly before: readonly DumpObjectRow[];
  /** The dump's tables the load replays. */
  readonly tables: readonly ReplayableTable[];
  /** `dumpObjectsPlan` of those tables: what the load puts back. */
  readonly plan: DumpObjectsPlan;
}): LoadSchemaLoss {
  const loaded = new Set(input.tables.map((t) => t.name.toLowerCase()));
  const answers = (view: DumpObjectRow): boolean =>
    referencedTables(view.sql).every((t) => loaded.has(t.toLowerCase()) || namesSpineTable(t.toLowerCase()));
  const after: DumpObjectRow[] = [
    ...input.tables.filter((t) => !namesSpineTable(t.name)).map((t) => ({ type: 'table', name: t.name, tbl_name: t.name, sql: t.ddl })),
    ...input.plan.replay.map((o) => ({ type: o.type, name: o.name, tbl_name: o.table, sql: o.ddl })),
    ...input.before.filter((o) => o.type === 'view' && answers(o)),
  ];
  const virtual = virtualTableNames(input.before);
  const lacking = compareSchemaObjects(input.before, after).missing.filter(
    (f) => !virtual.has(f.kind === 'table' ? f.name.toLowerCase() : f.table.toLowerCase()),
  );
  const unknown = input.tables.filter((t) => t.objects === undefined && !namesSpineTable(t.name)).map((t) => t.name);
  return { unknown, skipped: [...input.plan.skipped], lacking };
}

const LISTED = 20;
const listed = (names: readonly string[]): string =>
  `${names.slice(0, LISTED).join(', ')}${names.length > LISTED ? ` and ${names.length - LISTED} more` : ''}`;

/**
 * Refuses a load whose dump cannot say what it had, or names what it cannot put back, unless a person
 * accepted that. Answers what the load's admin row records, or null when there is nothing to record.
 *
 * `copy`: the load makes a copy for trying (a fork, a preview), never the only data. It goes ahead
 * past what it cannot put back (a trigger that writes), and the admin row and its answer say so.
 */
export function assertNoSchemaLoss(
  loss: LoadSchemaLoss,
  accept: AcceptSchemaLoss | undefined,
  opts: { readonly copy?: boolean } = {},
): (LoadSchemaLoss & { readonly reason?: string }) | null {
  const refusable = loss.unknown.length > 0 || (loss.skipped.length > 0 && !opts.copy);
  if (refusable && accept === undefined) {
    const parts = [
      ...(loss.unknown.length > 0 ? [`the dump does not say which indexes, triggers and views ${listed(loss.unknown)} had`] : []),
      ...(loss.skipped.length > 0 ? [`it names ${listed(loss.skipped)}, which a load cannot put back`] : []),
    ];
    throw substratError(
      'precondition_failed',
      `load refused: ${parts.join('; ')}; nothing was loaded. A person can load it anyway with acceptSchemaLoss and a reason, which the admin log records`,
    );
  }
  if (accept !== undefined && accept.reason.trim() === '') throw substratError('validation_failed', 'acceptSchemaLoss takes a reason');
  if (!refusable && loss.lacking.length === 0 && loss.skipped.length === 0) return null;
  return refusable ? { ...loss, reason: accept!.reason } : loss;
}

/** The admin row's record of a load's schema: what a person accepted and why, and what the scope held that the dump did not. */
export interface LoadSchemaRecord {
  readonly reason?: string;
  readonly unknown: readonly string[];
  readonly skipped: readonly string[];
  readonly lacking: readonly string[];
}

export function loadSchemaRecord(loss: LoadSchemaLoss & { readonly reason?: string }): LoadSchemaRecord {
  return {
    ...(loss.reason !== undefined ? { reason: loss.reason } : {}),
    unknown: [...loss.unknown],
    skipped: [...loss.skipped],
    lacking: loss.lacking.map((f) => `${f.kind} ${f.name}`),
  };
}
