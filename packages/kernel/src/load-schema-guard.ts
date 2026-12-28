/**
 * A load that would end with less schema than the scope had, refused before anything is dropped.
 *
 * A load (a restore, an import, a fork, a store move) drops every table and builds them again from
 * the dump. Whatever the dump does not put back is gone afterwards, and the journal still says the
 * migrations that made it ran, so nothing makes it again. This judges the load's end state BEFORE
 * the first drop, from what the load will do: the dump's tables, the objects its plan puts back
 * (`dumpObjectsPlan`), and the views, which a load does not drop and which still answer when every
 * table they read comes back.
 *
 * It is lost when the scope holds it now, or (where the host can replay them into an empty
 * database) the migrations the dump's journal names make it, and the end state would not have it.
 * Not lost: what a registered migration the dump's journal does NOT name makes, since the scope's
 * next migration pass makes it again (a targeted repair, or a backup older than the last push).
 * Kernel objects (`_substrat_*`) are `repairDerivedObjects`' to keep, and not judged.
 *
 * `unknown` names a module table the dump carries without its objects (one written before they
 * were carried) that the scope does not hold now: nothing says what it should have.
 */
import { namesSpineTable, referencedTables, substratError, type DumpObjectRow, type DumpObjectsPlan, type ReplayableTable } from '@substrat-run/contracts';
import { compareSchemaObjects, type SchemaFinding } from './schema-objects.js';
import { blankSqlComments, executableSqlStatements } from './sql-statements.js';

export interface LoadSchemaLoss {
  readonly lost: readonly SchemaFinding[];
  readonly unknown: readonly string[];
}

/** What a person loading anyway says, recorded with the load in the admin log. Never a default. */
export interface AcceptSchemaLoss {
  readonly reason: string;
}

const NAME = '("(?:[^"]|"")+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)';
const CREATED = new RegExp(`^\\s*create\\s+(?:temp(?:orary)?\\s+)?(?:unique\\s+)?(?:virtual\\s+)?(?:table|index|trigger|view)\\s+(?:if\\s+not\\s+exists\\s+)?${NAME}`, 'i');
const PLACED = new RegExp(`^\\s*create\\s+(?:temp(?:orary)?\\s+)?(?:unique\\s+)?(?:index|trigger)\\b[\\s\\S]*?\\bon\\s+${NAME}`, 'i');
const RENAMED = new RegExp(`^\\s*alter\\s+table\\s+${NAME}\\s+rename\\s+to\\s+${NAME}`, 'i');
const unquoted = (name: string): string => name.replace(/^["`[]|["`\]]$/g, '').replace(/""/g, '"').toLowerCase();

/** The names a migration's statements create or rename a table to, lowercased and unquoted. */
export function namesCreatedBy(sql: string): string[] {
  const names: string[] = [];
  for (const statement of executableSqlStatements(blankSqlComments(sql))) {
    const created = CREATED.exec(statement);
    if (created) names.push(unquoted(created[1]!));
    const renamed = RENAMED.exec(statement);
    if (renamed) names.push(unquoted(renamed[2]!));
  }
  return names;
}

/** The tables a migration's statements put an index or a trigger on, lowercased and unquoted. */
export function tablesGivenObjectsBy(sql: string): string[] {
  const tables: string[] = [];
  for (const statement of executableSqlStatements(blankSqlComments(sql))) {
    const placed = PLACED.exec(statement);
    if (placed) tables.push(unquoted(placed[1]!));
  }
  return tables;
}

/** A virtual table and the shadow tables SQLite keeps for it: an index over rows a load rebuilds or names (`unreadableIndexes`). */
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
  /** `appliedSchemaObjects` of the dump journal's migrations, where the host has an empty database to run them in. */
  readonly applied?: readonly DumpObjectRow[];
  /** `namesCreatedBy` every registered migration the dump's journal does not name. */
  readonly pending?: ReadonlySet<string>;
  /** `tablesGivenObjectsBy` every registered migration the dump's journal names: for `unknown` where `applied` is not given. */
  readonly made?: ReadonlySet<string>;
}): LoadSchemaLoss {
  const loaded = new Set(input.tables.map((t) => t.name.toLowerCase()));
  const answers = (view: DumpObjectRow): boolean =>
    referencedTables(view.sql).every((t) => loaded.has(t.toLowerCase()) || namesSpineTable(t.toLowerCase()));
  const after: DumpObjectRow[] = [
    ...input.tables.filter((t) => !namesSpineTable(t.name)).map((t) => ({ type: 'table', name: t.name, tbl_name: t.name, sql: t.ddl })),
    ...input.plan.replay.map((o) => ({ type: o.type, name: o.name, tbl_name: o.table, sql: o.ddl })),
    ...input.before.filter((o) => o.type === 'view' && answers(o)),
  ];
  const pending = input.pending ?? new Set<string>();
  const virtual = virtualTableNames([...input.before, ...(input.applied ?? [])]);
  const lost = new Map<string, SchemaFinding>();
  for (const expected of [input.before, input.applied ?? []]) {
    for (const f of compareSchemaObjects(expected, after).missing) {
      const name = f.name.toLowerCase();
      if (!pending.has(name) && !virtual.has(f.kind === 'table' ? name : f.table.toLowerCase())) lost.set(name, f);
    }
  }
  // With the migrations replayed, what they make is judged above; without, a table a migration gave
  // an index or a trigger, arriving without its objects into a scope that does not hold it, cannot be judged.
  const held = new Set(input.before.filter((o) => o.type === 'table').map((o) => o.name.toLowerCase()));
  const made = input.made ?? new Set<string>();
  const unknown = input.applied !== undefined ? [] : input.tables
    .filter((t) => t.objects === undefined && !namesSpineTable(t.name) && !held.has(t.name.toLowerCase()) && made.has(t.name.toLowerCase()))
    .map((t) => t.name);
  return { lost: [...lost.values()], unknown };
}

const LISTED = 20;

/** Refuses the load naming what it would lose, unless a person accepted that; answers what was accepted. */
export function assertNoSchemaLoss(loss: LoadSchemaLoss, accept: AcceptSchemaLoss | undefined): LoadSchemaLoss | null {
  if (loss.lost.length === 0 && loss.unknown.length === 0) return null;
  if (accept !== undefined) {
    if (accept.reason.trim() === '') throw substratError('validation_failed', 'loading with less schema takes a reason');
    return loss;
  }
  const named = loss.lost.map((f) => (f.kind === 'table' ? `table ${f.name}` : `${f.kind} ${f.name} on ${f.table}`));
  const parts = [
    ...(named.length > 0 ? [`it would end without ${named.slice(0, LISTED).join(', ')}${named.length > LISTED ? ` and ${named.length - LISTED} more` : ''}`] : []),
    ...(loss.unknown.length > 0 ? [`the dump does not say which indexes and triggers ${loss.unknown.slice(0, LISTED).join(', ')} had`] : []),
  ];
  throw substratError(
    'precondition_failed',
    `load refused: ${parts.join('; ')}; nothing was loaded. A person can load it anyway with acceptSchemaLoss and a reason, which the admin log records`,
  );
}

/** The admin row's record of a load a person let through with less schema: what went, and why. */
export interface SchemaLossAccepted {
  readonly reason: string;
  readonly lost: readonly string[];
  readonly unknown: readonly string[];
}

export function schemaLossAccepted(loss: LoadSchemaLoss & { readonly reason: string }): SchemaLossAccepted {
  return { reason: loss.reason, lost: loss.lost.map((f) => `${f.kind} ${f.name}`), unknown: [...loss.unknown] };
}
