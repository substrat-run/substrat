/**
 * The tables, indexes, triggers and views a scope should have, and the ones it lacks.
 *
 * A migration runs once. Whatever later removes what it made leaves the journal saying it is
 * applied, so nothing makes it again. This replays the applied migrations into an EMPTY database
 * and compares what they leave there with what a scope holds.
 *
 * Not `replayMigrations`: that one judges data loss, so it fills every table with made-up rows and
 * stops where the fence refuses, which it also does for a migration a scope applied before the fence.
 *
 * What it cannot see: an index the app's own later migration drops with its table, as a rebuild
 * does. The replay loses it the same way, so both sides agree.
 */
import { dumpObjectsPlan, isPlatformDumpTable, isRuntimeTable, type DumpObjectRow } from '@substrat-run/contracts';
import type { ReplayDatabase } from './migration-replay.js';
import { blankSqlComments, executableSqlStatements } from './sql-statements.js';

/** Most serious first: losing a unique index or a guard trigger loses a rule, not only speed. */
const KINDS = ['table', 'unique index', 'guard trigger', 'trigger', 'view', 'index'] as const;

/** Every object a migration can make, as `sqlite_master` holds it. A dump's own query reads fewer. */
export const SCHEMA_OBJECTS_QUERY = `SELECT type, name, tbl_name, sql FROM sqlite_master
  WHERE type IN ('table', 'index', 'trigger', 'view') AND sql IS NOT NULL ORDER BY name`;

/** One object, by name. Never its SQL, and nothing of any row. */
export interface SchemaFinding {
  readonly kind: (typeof KINDS)[number];
  readonly name: string;
  readonly table: string;
}

export interface AppliedStep {
  readonly moduleId: string;
  readonly version: string;
  readonly sql: string;
}

/** A migration that would not run in the empty database: nothing is claimed about the scope. */
export interface StepRefused {
  readonly checked: false;
  readonly key: string;
  readonly message: string;
}

export interface SchemaComparison {
  /** How many the expected side holds. */
  readonly expected: number;
  /** Expected, and not held. */
  readonly missing: readonly SchemaFinding[];
  /** On both sides under one name, on another table or with another definition. A table is compared by name only. */
  readonly different: readonly SchemaFinding[];
  /** Held, and not expected. */
  readonly extra: readonly SchemaFinding[];
}

export type AppliedSchemaComparison = ({ readonly checked: true } & SchemaComparison) | StepRefused;

/** The platform's names, SQLite's, and a runtime's own. */
const reserved = (name: string): boolean => isPlatformDumpTable(name) || isRuntimeTable(name) || /^sqlite_/i.test(name);

/** The modules' own objects by lowercased name. The kernel's (`_substrat_*`) are `repairDerivedObjects`' to keep. */
const byName = (rows: readonly DumpObjectRow[]): Map<string, DumpObjectRow> =>
  new Map(rows.filter((r) => !reserved(r.name) && !reserved(r.tbl_name)).map((r) => [r.name.toLowerCase(), r]));

/** A definition with comments, spacing and the letter case outside quotes taken out. */
function canonical(sql: string): string {
  return blankSqlComments(sql)
    .split(/('(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/\s+/g, ' ').replace(/ ?([^\w ]) ?/g, '$1').toLowerCase()))
    .join('')
    .trim();
}

function kindOf(o: DumpObjectRow): SchemaFinding['kind'] {
  if (o.type === 'table' || o.type === 'view') return o.type;
  if (o.type === 'index') return /^\s*create\s+unique\b/i.test(blankSqlComments(o.sql)) ? 'unique index' : 'index';
  try {
    // A load puts back exactly the triggers that are guards, so that rule says which ones are.
    const objects = [{ type: 'trigger' as const, name: o.name, ddl: o.sql }];
    return dumpObjectsPlan([{ name: o.tbl_name, ddl: '', objects }]).replay.length > 0 ? 'guard trigger' : 'trigger';
  } catch {
    return 'trigger';
  }
}

function findings(objects: readonly DumpObjectRow[]): SchemaFinding[] {
  return objects
    .map((o) => ({ kind: kindOf(o), name: o.name, table: o.tbl_name }))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || (a.name < b.name ? -1 : 1));
}

/**
 * What `steps` leave in `db`, which must be EMPTY.
 *
 * `steps` are the migrations a journal says are applied, in the order the host runs them,
 * kernel-derived ones included (an authored one may name what they made). `spineDdl` builds the
 * platform's tables first, for a migration that reads them.
 *
 * `db` is only asked to `exec` and `query`: no transaction and no PRAGMA of this function's own.
 * It is left holding the replayed schema.
 */
export function appliedSchemaObjects(
  db: Pick<ReplayDatabase, 'exec' | 'query'>,
  input: { readonly steps: readonly AppliedStep[]; readonly spineDdl?: string },
): { readonly checked: true; readonly rows: readonly DumpObjectRow[] } | StepRefused {
  if (input.spineDdl) for (const statement of executableSqlStatements(input.spineDdl)) db.exec(statement);
  for (const { moduleId, version, sql } of input.steps) {
    try {
      for (const statement of executableSqlStatements(sql)) {
        // Both reach a file outside `db`, and neither runs in a scope.
        if (/^(attach|vacuum)\b/i.test(statement)) throw new Error('it attaches a database or runs VACUUM, which a scope refuses');
        db.exec(statement);
      }
    } catch (e) {
      return { checked: false, key: `${moduleId}@${version}`, message: e instanceof Error ? e.message : String(e) };
    }
  }
  return { checked: true, rows: db.query<DumpObjectRow>(SCHEMA_OBJECTS_QUERY) };
}

/** Two sets of `SCHEMA_OBJECTS_QUERY` rows, compared by name and definition. */
export function compareSchemaObjects(expectedRows: readonly DumpObjectRow[], actualRows: readonly DumpObjectRow[]): SchemaComparison {
  const expected = byName(expectedRows);
  const actual = byName(actualRows);
  const same = (a: DumpObjectRow, b: DumpObjectRow): boolean =>
    a.type === b.type && (a.type === 'table' || (a.tbl_name.toLowerCase() === b.tbl_name.toLowerCase() && canonical(a.sql) === canonical(b.sql)));
  const only = (these: Map<string, DumpObjectRow>, those: Map<string, DumpObjectRow>) => [...these].filter(([n]) => !those.has(n)).map(([, o]) => o);
  return {
    expected: expected.size,
    missing: findings(only(expected, actual)),
    different: findings([...expected].filter(([n, o]) => actual.has(n) && !same(o, actual.get(n)!)).map(([, o]) => o)),
    extra: findings(only(actual, expected)),
  };
}

/** Both in a row: replay `steps` into the empty `db`, and compare what they leave with `actual`. */
export function compareAppliedSchema(
  db: Pick<ReplayDatabase, 'exec' | 'query'>,
  input: { readonly steps: readonly AppliedStep[]; readonly actual: readonly DumpObjectRow[]; readonly spineDdl?: string },
): AppliedSchemaComparison {
  const applied = appliedSchemaObjects(db, input);
  return applied.checked ? { checked: true, ...compareSchemaObjects(applied.rows, input.actual) } : applied;
}
