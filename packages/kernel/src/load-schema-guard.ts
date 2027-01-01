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
 * - a dump that does not say it looked for views (no `objectKinds`, written before views were
 *   carried) is refused when the app's registered migrations make one, named by a look at their text.
 *
 * A person can load anyway with `acceptSchemaLoss` and a reason, recorded in the admin row. What the
 * scope held before and the dump does not name (`lacking`) refuses nothing, since a backup older than
 * the last push is a legitimate source and the next migration pass makes what is newer; it is recorded
 * in the load's admin row, so a source that was already short shows. Kernel objects (`_substrat_*`)
 * are `repairDerivedObjects`' to keep, and not judged.
 */
import { dumpObjectsPlan, isPlatformDumpTable, namesSpineTable, substratError, type DumpObjectRow, type DumpObjectsPlan, type EmptyCells, type ReplayableTable, type ScopeId } from '@substrat-run/contracts';
import { compareSchemaObjects, type SchemaFinding } from './schema-objects.js';
import { blankSqlComments, executableSqlStatements } from './sql-statements.js';

export interface LoadSchemaLoss {
  /** Module tables the dump carries with no word about their objects. */
  readonly unknown: readonly string[];
  /** Objects the dump names that the load cannot put back. */
  readonly skipped: readonly string[];
  /** Views the app's migrations make, where the dump does not say whether it looked for views. */
  readonly unknownViews: readonly string[];
  /** What the scope held before that the load's end would not hold. Recorded, never refused. */
  readonly lacking: readonly SchemaFinding[];
  /** `skipped` as the refusal says it, each with its kind (`unique index x`, `trigger y`). Text only. */
  readonly skippedAs?: readonly string[];
}

/** What a person loading anyway says, recorded with the load in the admin log. Never a default. */
export interface AcceptSchemaLoss {
  readonly reason: string;
}

/** A person's word to load a copy's empty cells as NULL, and the columns it was used on. Recorded with the load in the admin log. */
export interface AcceptedEmptyCells {
  readonly reason: string;
  readonly cells: readonly EmptyCells[];
}

/** What a restore may carry beside its dump (`ScopeHost.restoreScope`). */
export interface RestoreScopeOptions {
  readonly sourceScopeId?: ScopeId;
  readonly acceptSchemaLoss?: AcceptSchemaLoss;
  readonly acceptEmptyCells?: AcceptedEmptyCells;
  /**
   * The tables, indexes, triggers and views the scope holds where it is served, read before the load.
   * For a scope another deployment serves: this host's copy is a placeholder, so what the load would
   * leave the scope without is judged by these. Absent, the host reads its own.
   */
  readonly servingObjects?: readonly DumpObjectRow[];
  /**
   * `loadedFrom` says what the caller was handed, and is recorded on the restore's admin row beside
   * whether the tables are a masked copy's (`isMaskedDump`).
   */
  readonly loadedFrom?: 'file' | 'held-backup';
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

/** What `before` holds that `after` does not, a virtual table's own apart. */
function goneBetween(before: readonly DumpObjectRow[], after: readonly DumpObjectRow[]): SchemaFinding[] {
  const virtual = virtualTableNames(before);
  return compareSchemaObjects(before, after).missing.filter((f) => !virtual.has(f.kind === 'table' ? f.name.toLowerCase() : f.table.toLowerCase()));
}

/** `LoadSchemaRecord.lacking`, from two reads of one scope around a load: for a deployment whose build answers no record. */
export const schemaObjectsGone = (before: readonly DumpObjectRow[], after: readonly DumpObjectRow[]): string[] =>
  goneBetween(before, after).map((f) => `${f.kind} ${f.name}`);

const NAME = '("(?:[^"]|"")+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)';
const VIEW_MADE = new RegExp(`^\\s*create\\s+view\\s+(?:if\\s+not\\s+exists\\s+)?(?:main\\.)?${NAME}`, 'i');
const VIEW_DROPPED = new RegExp(`^\\s*drop\\s+view\\s+(?:if\\s+exists\\s+)?(?:main\\.)?${NAME}`, 'i');
const unquoted = (name: string): string => name.replace(/^["`[]|["`\]]$/g, '').replace(/""/g, '"');

/** The views a module's migrations leave made, in order, by a look at their text: a `CREATE VIEW` not dropped again later. */
export function viewsMadeBy(migrations: readonly string[]): string[] {
  const made = new Map<string, string>();
  for (const sql of migrations) {
    for (const statement of executableSqlStatements(blankSqlComments(sql))) {
      const created = VIEW_MADE.exec(statement);
      if (created) made.set(unquoted(created[1]!).toLowerCase(), unquoted(created[1]!));
      const dropped = VIEW_DROPPED.exec(statement);
      if (dropped) made.delete(unquoted(dropped[1]!).toLowerCase());
    }
  }
  return [...made.values()];
}

export function loadSchemaLoss(input: {
  /** `SCHEMA_OBJECTS_QUERY` over the scope the load replaces, read before anything is dropped (`servingObjects` where another deployment serves it). */
  readonly before: readonly DumpObjectRow[];
  /** The dump's tables the load replays. */
  readonly tables: readonly ReplayableTable[];
  /** `dumpObjectsPlan` of those tables: what the load puts back. */
  readonly plan: DumpObjectsPlan;
  /** `viewsMadeBy` the registered modules' migrations: judged only where the dump does not say it looked for views. */
  readonly viewsMade?: readonly string[];
}): LoadSchemaLoss {
  // A load drops every view and makes the dump's again, so its end holds those alone.
  const after: DumpObjectRow[] = [
    ...input.tables.filter((t) => !namesSpineTable(t.name)).map((t) => ({ type: 'table', name: t.name, tbl_name: t.name, sql: t.ddl })),
    ...input.plan.replay.map((o) => ({ type: o.type, name: o.name, tbl_name: o.type === 'view' ? o.name : o.table, sql: o.ddl })),
  ];
  const lacking = goneBetween(input.before, after);
  const unknown = input.tables.filter((t) => t.objects === undefined && !isPlatformDumpTable(t.name)).map((t) => t.name);
  const hasModuleTable = input.tables.some((t) => !isPlatformDumpTable(t.name));
  const unknownViews = input.plan.viewsKnown || !hasModuleTable ? [] : [...(input.viewsMade ?? [])];
  const named = new Map(input.tables.flatMap((t) => (t.objects ?? []).map((o) => [o.name, o] as const)));
  const skippedAs = input.plan.skipped.map((name) => {
    const o = named.get(name);
    return o ? `${o.type === 'index' && /^\s*create\s+unique\s/i.test(o.ddl) ? 'unique ' : ''}${o.type} ${name}` : name;
  });
  return { unknown, skipped: [...input.plan.skipped], unknownViews, lacking, skippedAs };
}

const LISTED = 20;
const listed = (names: readonly string[]): string =>
  `${names.slice(0, LISTED).join(', ')}${names.length > LISTED ? ` and ${names.length - LISTED} more` : ''}`;

/**
 * The loss a load records once its replay left out views it could not read (`replayDumpObjects`,
 * under a person's reason): each joins what it skipped. `loss` is null when the guard had nothing to record.
 */
export function withViewsLeftOut(
  loss: (LoadSchemaLoss & { readonly reason?: string }) | null,
  views: readonly string[],
  reason: string,
): (LoadSchemaLoss & { readonly reason?: string }) | null {
  if (views.length === 0) return loss;
  const base = loss ?? { unknown: [], skipped: [], unknownViews: [], lacking: [] };
  return { ...base, skipped: [...base.skipped, ...views], reason };
}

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
  const refusable = loss.unknown.length > 0 || (loss.skipped.length > 0 && !opts.copy) || loss.unknownViews.length > 0;
  if (refusable && accept === undefined) {
    const parts = [
      ...(loss.unknown.length > 0 ? [`the dump does not say which indexes, triggers and views ${listed(loss.unknown)} had`] : []),
      ...(loss.skipped.length > 0 ? [`it names ${listed(loss.skippedAs ?? loss.skipped)}, which a load cannot put back`] : []),
      ...(loss.unknownViews.length > 0 ? [`the dump does not say whether it holds the views ${listed(loss.unknownViews)}, which the app's migrations make`] : []),
      // What the scope has now and the load would end without: said, never what makes the load refusable.
      ...(loss.lacking.length > 0 ? [`the scope now has ${listed(loss.lacking.map((f) => `the ${f.kind} ${f.name}`))}, which would be gone`] : []),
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
  readonly unknownViews: readonly string[];
  readonly lacking: readonly string[];
}

export function loadSchemaRecord(loss: LoadSchemaLoss & { readonly reason?: string }): LoadSchemaRecord {
  return {
    ...(loss.reason !== undefined ? { reason: loss.reason } : {}),
    unknown: [...loss.unknown],
    skipped: [...loss.skipped],
    unknownViews: [...loss.unknownViews],
    lacking: loss.lacking.map((f) => `${f.kind} ${f.name}`),
  };
}

/** The reason an uploaded file that names none of its schema loads under (`uploadedFileAccept`). */
export const UPLOADED_FILE_REASON = "the file does not carry the app's indexes, triggers and views";

/**
 * The reason the server sets for a file a person uploads (a dashboard restore, `POST …/restore`) that
 * carries none of the app's indexes, triggers and views: no module table says which kinds it looked
 * for (`objectKinds`), and it names nothing a load cannot put back. Such a file is what every export
 * wrote before objects were carried, and what a masked export writes, so it loads as it always did,
 * and the admin row and the answer name what was not put back (`lacking`), where the scope could be
 * read before the load. Asked only at those two
 * upload doors, after the staff gate: a move, a promote copy, a fork and a rollback are still judged
 * by the guard alone. Answers nothing for any other file, which the guard judges as it is.
 */
export function uploadedFileAccept(tables: readonly ReplayableTable[]): AcceptSchemaLoss | undefined {
  const modules = tables.filter((t) => !isPlatformDumpTable(t.name));
  if (modules.length === 0 || modules.some((t) => t.objectKinds !== undefined) || dumpObjectsPlan(tables).skipped.length > 0) return undefined;
  return { reason: UPLOADED_FILE_REASON };
}
