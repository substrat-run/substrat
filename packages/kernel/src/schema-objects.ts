/**
 * The indexes and triggers a scope should have, and the ones it lacks.
 *
 * A migration runs once. Whatever later removes what it made leaves the journal saying it is
 * applied, so nothing makes it again: a load from a dump that carried no `objects` is one such way.
 * This replays the applied migrations into an EMPTY database and compares the indexes and triggers
 * they leave there with the ones a scope holds.
 *
 * Not `replayMigrations`: that one judges data loss, so it fills every table with made-up rows and
 * stops where the fence refuses, which it also does for a migration a scope applied before the fence.
 *
 * What it cannot see: an index the app's own later migration drops with its table. The replay loses
 * it the same way, so both sides agree.
 */
import { dumpObjectsOf, dumpObjectsPlan, DUMP_OBJECTS_QUERY, type DumpObjectRow, type ScopeDumpObject } from '@substrat-run/contracts';
import type { ReplayDatabase } from './migration-replay.js';
import { blankSqlComments, executableSqlStatements } from './sql-statements.js';

/** Most serious first: losing a unique index or a guard trigger loses a rule, not only speed. */
const KINDS = ['unique index', 'guard trigger', 'trigger', 'index'] as const;

/** One index or trigger, by name. Never its SQL, and nothing of any row. */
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

export type AppliedSchemaComparison =
  | {
      readonly checked: true;
      /** How many the applied migrations make. */
      readonly expected: number;
      /** Made by an applied migration, and not in the scope. */
      readonly missing: readonly SchemaFinding[];
      /** In both under one name, on another table or with another definition. */
      readonly different: readonly SchemaFinding[];
      /** In the scope, and made by none of the applied migrations given. */
      readonly extra: readonly SchemaFinding[];
    }
  /** A migration that would not run in the empty database: nothing is claimed about the scope. */
  | { readonly checked: false; readonly key: string; readonly message: string };

interface Held extends ScopeDumpObject {
  readonly table: string;
}

/** The modules' own objects by lowercased name. The kernel's (`_substrat_*`) are `repairDerivedObjects`' to keep. */
function byName(rows: readonly DumpObjectRow[]): Map<string, Held> {
  const objectsOf = dumpObjectsOf(rows);
  const tables = new Set(rows.map((r) => r.tbl_name));
  return new Map([...tables].flatMap((table) => (objectsOf(table).objects ?? []).map((o) => [o.name.toLowerCase(), { ...o, table }] as const)));
}

/** A definition with comments, spacing and the letter case outside quotes taken out. */
function canonical(sql: string): string {
  return blankSqlComments(sql)
    .split(/('(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/\s+/g, ' ').replace(/ ?([^\w ]) ?/g, '$1').toLowerCase()))
    .join('')
    .trim();
}

function kindOf(o: Held): SchemaFinding['kind'] {
  if (o.type === 'index') return /^\s*create\s+unique\b/i.test(blankSqlComments(o.ddl)) ? 'unique index' : 'index';
  try {
    // A load puts back exactly the triggers that are guards, so that rule says which ones are.
    return dumpObjectsPlan([{ name: o.table, ddl: '', objects: [o] }]).replay.length > 0 ? 'guard trigger' : 'trigger';
  } catch {
    return 'trigger';
  }
}

function findings(objects: readonly Held[]): SchemaFinding[] {
  return objects
    .map((o) => ({ kind: kindOf(o), name: o.name, table: o.table }))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || (a.name < b.name ? -1 : 1));
}

/**
 * Replay `steps` into `db`, which must be EMPTY, and compare what they leave with `actual`.
 *
 * `steps` are the running version's migrations that the scope's journal says are applied, in the
 * order its host runs them, kernel-derived ones included (an authored one may name what they made).
 * `actual` is what `DUMP_OBJECTS_QUERY` reads from the scope. `spineDdl` builds the platform's
 * tables first, for a migration that reads them.
 *
 * `db` is only asked to `exec` and `query`: no transaction and no PRAGMA of this function's own.
 * It is left holding the replayed schema.
 */
export function compareAppliedSchema(
  db: Pick<ReplayDatabase, 'exec' | 'query'>,
  input: { readonly steps: readonly AppliedStep[]; readonly actual: readonly DumpObjectRow[]; readonly spineDdl?: string },
): AppliedSchemaComparison {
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
  const expected = byName(db.query<DumpObjectRow>(DUMP_OBJECTS_QUERY));
  const actual = byName(input.actual);
  const same = (a: Held, b: Held): boolean =>
    a.type === b.type && a.table.toLowerCase() === b.table.toLowerCase() && canonical(a.ddl) === canonical(b.ddl);
  const only = (these: Map<string, Held>, those: Map<string, Held>): Held[] => [...these].filter(([n]) => !those.has(n)).map(([, o]) => o);
  return {
    checked: true,
    expected: expected.size,
    missing: findings(only(expected, actual)),
    different: findings([...expected].filter(([n, o]) => actual.has(n) && !same(o, actual.get(n)!)).map(([, o]) => o)),
    extra: findings(only(actual, expected)),
  };
}
