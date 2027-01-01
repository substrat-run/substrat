/**
 * A vertical's migrations, replayed against a scope that holds data, through the data-loss fence
 * (#115, #2321).
 *
 * The fence (`migration-fence.ts`) judges an authored migration at apply, against the rows a scope
 * actually holds — which closes a populated scope when it refuses. This asks the same question
 * earlier, outside any host: it applies a vertical's modules in the order a host registers them,
 * and before every authored migration it gives every table the fence measures a row and every
 * column a value, so every migration meets a populated scope. `lint:migration-fence` runs it over
 * every vertical in this repository; `substrat push` runs it through the VERTICAL's own kernel
 * before upload — the copy of this code the scope will run at apply — which is why it lives here
 * and not in a tool: the CLI is Apache-2.0 and reaches it at run time, never as a dependency.
 *
 * The database is the caller's: an empty in-memory SQLite it hands in as a {@link ReplayDatabase}
 * (the kernel imports no driver). Nothing here reads a real scope, the network or the environment,
 * and a migration cannot reach a file either: the fence refuses ATTACH before it runs, and
 * `VACUUM INTO` cannot run inside the transaction each migration replays in.
 *
 * What a synthetic row cannot stand in for: foreign keys are off (a made-up value satisfies no
 * reference), and so are CHECK constraints, so a cascade's loss is the run-time fence's to catch.
 *
 * **A migration that cannot run on made-up values** is not a loss, and is reported apart from a
 * refusal, so a caller can tell "this would lose data" from "this could not be checked":
 * - A JSON list column moved into rows (`INSERT INTO … SELECT … FROM t, json_each(t.list)`) meets
 *   text that is not JSON. It is replayed again with every made-up text wrapped as a one-element
 *   list, and judged on that. Only where each statement that reads JSON is a plain `INSERT` over a
 *   whole list ({@link readsJsonListsOnly}): an INSERT only adds rows, so no loss can hide in what
 *   the list was made up to hold. A `DELETE … WHERE json_extract(…)` would match nothing and pass.
 *   A refusal there of a migration declaring `moves` is not believed, and it is skipped: made-up
 *   elements cannot show whether a move is short.
 * - Any other is SKIPPED: its schema change is made on emptied tables, so the migrations after it
 *   are still judged, and it is named in {@link ReplayOutcome.skipped}. Never counted as passed.
 * - One that cannot run on empty tables either (it reads a table that is not there) leaves no
 *   schema to go on from, and stops the replay.
 *
 * **An index or a trigger a migration loses** is reported beside all this, and refused by nothing
 * here ({@link ReplayOutcome.lostObjects}). SQLite drops a table's indexes and triggers with the
 * table, so a create-copy-drop-rename rebuild that does not make them again keeps every row and
 * loses a UNIQUE guarantee, or a scan's index. The fence counts rows and values, and cannot see it.
 */
import { isRuntimeTable, isSubstratError, namesSpineTable } from '@substrat-run/contracts';
import { fencedTables } from './migration-fence.js';
import { moduleMigrations } from './module-migrations.js';
import type { ScopedSql, SqlMigration, SqlValue } from './scope-host.js';
import { assertWithinSqlLimits } from './sql-limits.js';
import { executableSqlStatements } from './sql-statements.js';
import { runMigrationStatements } from './table-ownership.js';

/**
 * The shape of {@link replayMigrations} and its outcome. A caller reaching a kernel it did not
 * build against (`substrat push`, through the vertical's own) checks this before calling, and
 * treats any other value as "this kernel's replay is not one I know how to call".
 */
export const MIGRATION_REPLAY_API = 1;

/** An empty database the replay may do anything to. SQLite: the fence measures with its SQL. */
export interface ReplayDatabase {
  /** Run SQL text holding any number of statements, with no parameters. */
  exec(sql: string): void;
  query<T = Record<string, SqlValue>>(sql: string, params?: readonly SqlValue[]): T[];
  run(sql: string, params?: readonly SqlValue[]): { changes: number };
}

/** Structural, as `moduleMigrations` takes it: a `ModuleRegistration` fits, and so does one read as data. */
export type ReplayModule = Parameters<typeof moduleMigrations>[0];

/** The fence's own refusals, by the `reason` it throws them with: everything else is "could not check". */
const FENCE_REASONS = new Set(['data_loss', 'migration_declaration', 'migration_temp', 'migration_attach']);

/** A migration that could not be run on synthetic data, and what SQLite said. */
export interface Unchecked {
  readonly key: string;
  readonly message: string;
}

/** An index or a trigger of a module's own that a migration removed without naming it. */
export interface LostObject {
  /** The migration that removed it, `<module>@<version>`. */
  readonly key: string;
  readonly type: 'index' | 'trigger';
  /** An index that also refused a duplicate. */
  readonly unique: boolean;
  readonly name: string;
  /** The table it was on, which is still there. */
  readonly table: string;
}

export interface ReplayOutcome {
  /** Authored migrations across the modules — the ones the fence judges. */
  readonly authored: number;
  /** Authored migrations that ran against a populated scope and passed the fence. */
  readonly passed: number;
  /** The fence refused this migration: it would lose data a scope holds. The replay stopped here. */
  readonly refused?: { readonly key: string; readonly reason: string; readonly message: string };
  /**
   * Set whenever an authored migration went unchecked, so a caller that knows no `skipped` still
   * reads the replay as incomplete: the migration the replay stopped at, or, when it reached the
   * end, the first of `skipped`.
   */
  readonly failed?: Unchecked;
  /** Migrations that could not be judged and were passed over; the ones after them were judged. */
  readonly skipped?: readonly Unchecked[];
  /** Every declared move and discard that passed, with its reason — what a reviewer reads beside the SQL. */
  readonly declared: readonly string[];
  /**
   * What the modules' own migrations lost and never made again, judged at the end of the replay; absent
   * when nothing was, and when the replay stopped before the end, since a later migration may repair it.
   * `DROP INDEX x` or `DROP TRIGGER x` is how one is removed on purpose, and is not listed: in the
   * migration itself, or, `IF EXISTS`, in a later one when that migration has shipped.
   *
   * Made again means the same thing on the same table, under any name; under its own name an index that
   * was not UNIQUE, or a trigger, may do something else. Not seen: one whose table was made again under a
   * new name (`moves` to a table that keeps it), and a UNIQUE written inside the table that is left out of
   * the new one. Listed although the guarantee holds: a unique index that became a UNIQUE in the table.
   */
  readonly lostObjects?: readonly LostObject[];
}

const quote = (n: string): string => `"${n.replace(/"/g, '""')}"`;

declare const TextEncoder: new () => { encode(input: string): Uint8Array };
const utf8 = new TextEncoder();

/**
 * A value of the column's type, unique per table, column and row so no UNIQUE collides. The
 * declared type is read by SQLite's own affinity rules, in their order (INT, then CHAR/CLOB/TEXT,
 * then BLOB, then REAL/FLOA/DOUB), so a STRICT table — which refuses a value of another type —
 * gets one it stores: a BLOB column a blob, never text.
 */
function valueFor(type: string, table: string, column: string, n: number): SqlValue {
  const text = `${table}.${column}#${n}`;
  if (/int/i.test(type)) return 1_000_000 + n;
  if (/char|clob|text/i.test(type)) return text;
  if (/blob/i.test(type)) return utf8.encode(text);
  if (/real|floa|doub/i.test(type)) return n + 0.5;
  return text;
}

/**
 * Give every table the fence measures a row, and every column a value, so the next migration
 * meets a populated scope. The fence's own list, so the replay fills exactly what is judged.
 * Straight to the database: this is the replay's setup, not SQL a scope would run.
 */
function populate(db: ReplayDatabase, sql: ScopedSql, next: () => number): void {
  for (const name of fencedTables(sql)) {
    const columns = db.query<{ name: string; type: string }>('SELECT name, type FROM pragma_table_info(?)', [name]);
    const rows = Number(db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${quote(name)}`)[0]!.n);
    if (rows === 0) {
      db.run(
        `INSERT INTO ${quote(name)} (${columns.map((c) => quote(c.name)).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        columns.map((c) => valueFor(c.type, name, c.name, next())),
      );
      continue;
    }
    for (const c of columns) {
      const held = Number(db.query<{ n: number }>(`SELECT COUNT(${quote(c.name)}) AS n FROM ${quote(name)}`)[0]!.n);
      if (held === 0) db.run(`UPDATE ${quote(name)} SET ${quote(c.name)} = ?`, [valueFor(c.type, name, c.name, next())]);
    }
  }
}

/** One identifier as SQL spells it: quoted in any of SQLite's four ways, or bare. */
const IDENT = String.raw`(?:"(?:[^"]|"")*"|\`(?:[^\`]|\`\`)*\`|'(?:[^']|'')*'|\[[^\]]*\]|[^\s.;()]+)`;
const NAMED_DROP = new RegExp(String.raw`^\s*drop\s+(?:index|trigger)\s+(?:if\s+exists\s+)?(?:${IDENT}\s*\.\s*)?(${IDENT})\s*$`, 'i');
const CREATE_NAME = new RegExp(String.raw`^\s*create\s+(unique\s+)?(index|trigger)\s+(?:if\s+not\s+exists\s+)?(?:${IDENT}\s*\.\s*)?${IDENT}`, 'i');

/** The name an identifier spells, in the lower case SQLite compares names in. */
const nameOf = (ident: string): string => {
  const q = ident[0]!;
  const bare = q === '[' ? ident.slice(1, -1) : /["'`]/.test(q) ? ident.slice(1, -1).split(q + q).join(q) : ident;
  return bare.toLowerCase();
};

/** An index's table, where its text names it: held beside the text, which a rename of the table rewrites. */
const ON_TABLE = new RegExp(String.raw`^\s*on\s+${IDENT}`, 'i');

/** What an index or a trigger does and where, its own name left out: the same under a new name is the same guarantee. */
interface Form {
  readonly table: string;
  readonly does: string;
}

interface Held extends Omit<LostObject, 'key' | 'table'> {
  /** Every form it has had, the newest last: `ALTER TABLE` moves it to another table and rewrites its text. */
  readonly forms: readonly Form[];
}

interface Lost extends Held {
  readonly key: string;
}

/**
 * The indexes and triggers the modules wrote, by lowercased name. Left out: SQLite's own (the index
 * behind a PRIMARY KEY or a UNIQUE in the table, which has no SQL and is the table's), and the
 * platform's, which `repairDerivedObjects` puts back.
 */
function heldObjects(db: ReplayDatabase): Map<string, Held> {
  const rows = db.query<{ type: 'index' | 'trigger'; name: string; tbl_name: string; sql: string }>(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND sql IS NOT NULL",
  );
  return new Map(
    rows
      .filter((r) => ![r.name, r.tbl_name].some((n) => namesSpineTable(n) || isRuntimeTable(n)))
      .map((r) => {
        const unique = Boolean(CREATE_NAME.exec(r.sql)?.[1]);
        const body = r.sql.replace(CREATE_NAME, '');
        const text = (r.type === 'index' ? body.replace(ON_TABLE, '') : body).replace(/["`[\]]/g, '').replace(/\s+/g, '').toLowerCase();
        const does = `${unique ? 'unique ' : ''}${r.type} ${text}`;
        return [r.name.toLowerCase(), { type: r.type, unique, name: r.name, forms: [{ table: r.tbl_name.toLowerCase(), does }] }];
      }),
  );
}

/** Is `lost` made again now: the same on a table it was on, or, was it no UNIQUE, its own name there? */
const stands = (held: ReadonlyMap<string, Held>, lost: Held): boolean => {
  const own = held.get(lost.name.toLowerCase())?.forms.at(-1);
  if (own && !lost.unique && lost.forms.some((f) => f.table === own.table)) return true;
  return [...held.values()].some((h) => lost.forms.some((f) => f.table === h.forms.at(-1)!.table && f.does === h.forms.at(-1)!.does));
};

/** The indexes and triggers there are, each with its past forms, and those lost on the way. */
interface Tracked {
  readonly held: ReadonlyMap<string, Held>;
  readonly lost: readonly Lost[];
}

/**
 * `was`, after one more statement of migration `key`. Read statement by statement, because the order
 * decides: `DROP INDEX x` gives up the `x` of that moment, not one made after it.
 */
function trackStatement(was: Tracked, now: ReadonlyMap<string, Held>, statement: string, key: string): Tracked {
  const drop = NAMED_DROP.exec(statement);
  const dropped = drop ? nameOf(drop[1]!) : undefined;
  const gone = [...was.held].filter(([name]) => !now.has(name) && name !== dropped);
  const held = [...now].map(([name, h]): [string, Held] => {
    const before = was.held.get(name)?.forms ?? [];
    const form = h.forms[0]!;
    const last = before.at(-1);
    return [name, { ...h, forms: last?.table === form.table && last.does === form.does ? before : [...before, form] }];
  });
  return {
    held: new Map(held),
    // A drop by name also says of one lost earlier that it may go.
    lost: [...was.lost.filter((l) => l.name.toLowerCase() !== dropped), ...gone.map(([, h]) => ({ key, ...h }))],
  };
}

/** A made-up text value (`valueFor`), wherever a migration has copied it: never a literal of the vertical's own. */
const MADE_UP = '*.*#[0-9]*';

/**
 * Wrap every made-up text as a one-element JSON list, or unwrap it. The same text becomes the same
 * list in every table, so rows that matched still match and a UNIQUE column stays unique.
 */
function jsonLists(db: ReplayDatabase, sql: ScopedSql, to: 'list' | 'text'): void {
  for (const name of fencedTables(sql)) {
    for (const { name: column } of db.query<{ name: string }>('SELECT name FROM pragma_table_info(?)', [name])) {
      const c = quote(column);
      const [value, glob] = to === 'list' ? [`json_array(${c})`, MADE_UP] : [`json_extract(${c}, '$[0]')`, `[[]"${MADE_UP}"]`];
      db.run(
        `UPDATE ${quote(name)} SET ${c} = ${value} WHERE typeof(${c}) = 'text' AND ${c} GLOB ? AND ${to === 'list' ? 'NOT ' : ''}json_valid(${c})`,
        [glob],
      );
    }
  }
}

/**
 * Does this migration read JSON only as whole lists, and only to INSERT what they hold? Read off
 * the text, so every shape not recognised answers no, and the migration is skipped instead.
 */
function readsJsonListsOnly(migration: SqlMigration): boolean {
  const reading = executableSqlStatements(migration.sql).filter((s) => /\bjsonb?(_\w+)?\s*\(|->/i.test(s));
  return (
    reading.length > 0 &&
    reading.every(
      (s) =>
        /^\s*insert\s+into\b/i.test(s) &&
        !/\bdo\s+update\b|->|\$/i.test(s) &&
        (s.match(/\bjsonb?(_\w+)?\s*\(/gi) ?? []).every((call) => /^json_each\s*\($/i.test(call)),
    )
  );
}

/**
 * Replay `modules`, in order, against a populated scope in `db`. `spineDdl` builds the platform's
 * `_substrat_*` tables first, for an authored migration that reads them (adapter-sqlite's
 * `SCOPE_SPINE_DDL`); without it such a migration is {@link ReplayOutcome.failed}, not refused.
 *
 * Stops at the first refusal, and at a migration that cannot run even on empty tables: the
 * migrations after it would replay against a schema no scope ever had.
 */
export function replayMigrations(
  db: ReplayDatabase,
  modules: readonly ReplayModule[],
  opts: {
    readonly spineDdl?: string;
    /** Called before each migration runs — a caller bounding the replay's time reads progress here. */
    readonly onMigration?: (key: string, authored: boolean) => void;
    /** Called as each migration is skipped, for a caller that may never see the outcome. */
    readonly onSkipped?: (skipped: Unchecked) => void;
  } = {},
): ReplayOutcome {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('PRAGMA ignore_check_constraints = ON');
  if (opts.spineDdl) db.exec(opts.spineDdl);
  // What a scope's `ctx.sql` is judged by: node's SQLite does not enforce a Durable Object's
  // limits, and the fence's measuring queries must stay inside them.
  const sql: ScopedSql = {
    query: <T>(q: string, p: readonly SqlValue[] = []) => {
      assertWithinSqlLimits(q);
      return db.query<T>(q, p);
    },
    exec: (q: string, p: readonly SqlValue[] = []) => db.run(q, p),
  };
  const authored = modules.reduce((n, m) => n + (m.migrations?.length ?? 0), 0);
  const declared: string[] = [];
  const skipped: Unchecked[] = [];
  let tracked: Tracked = { held: heldObjects(db), lost: [] };
  let passed = 0;
  let n = 0;
  const hasTable = (table: string): boolean =>
    db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? COLLATE NOCASE", [table]).length > 0;
  /** Lost with a table this migration discards for good, so a later table of that name does not owe it. */
  const discarded = (migration: SqlMigration, lost: Lost): boolean =>
    Object.keys(migration.discards ?? {}).some((t) => t.toLowerCase() === lost.forms.at(-1)!.table) && !lost.forms.some((f) => hasTable(f.table));
  const outcome = (end: Pick<ReplayOutcome, 'refused' | 'failed'> = {}): ReplayOutcome => ({
    authored,
    passed,
    ...(skipped.length > 0 ? { failed: skipped[0]!, skipped } : {}),
    ...end,
    declared,
  });
  for (const mod of modules) {
    const own = new Set((mod.migrations ?? []).map((m) => m.version));
    for (const migration of moduleMigrations(mod)) {
      const key = `${mod.manifest.id}@${migration.version}`;
      const isAuthored = own.has(migration.version);
      opts.onMigration?.(key, isAuthored);
      /** Run the migration once, in a transaction of its own, on the rows `before` leaves. */
      const attempt = (before: () => void, after?: () => void): Attempt => {
        let now = tracked;
        db.exec('BEGIN');
        try {
          before();
          runMigrationStatements(
            sql,
            migration,
            (st) => {
              db.exec(st);
              if (/^\s*(?:create|alter|drop)\b/i.test(st)) now = trackStatement(now, heldObjects(db), st, key);
            },
            { key, authored: isAuthored },
          );
          after?.();
          db.exec('COMMIT');
          tracked = { held: now.held, lost: now.lost.filter((l) => !stands(now.held, l) && !discarded(migration, l)) };
          return {};
        } catch (err) {
          db.exec('ROLLBACK');
          const message = err instanceof Error ? err.message : String(err);
          const reason = isSubstratError(err) ? err.extensions.reason : undefined;
          return typeof reason === 'string' && FENCE_REASONS.has(reason) ? { refused: { key, reason, message } } : { failed: { key, message } };
        }
      };
      const fill = (): void => populate(db, sql, () => ++n);
      let result = attempt(() => {
        if (isAuthored) fill();
      });
      if (isAuthored && result.failed && /malformed JSON/i.test(result.failed.message) && readsJsonListsOnly(migration)) {
        const onLists = attempt(
          () => {
            fill();
            jsonLists(db, sql, 'list');
          },
          // Back to text, so a later migration is judged on the values every other one is.
          () => jsonLists(db, sql, 'text'),
        );
        // A move is verified by counting what arrived, and a made-up element matches no row of
        // another table: a join on it arrives short here and whole in a real scope. That refusal
        // proves nothing, so the migration stays unchecked.
        const declaresMoves = Object.keys(migration.moves ?? {}).length > 0;
        if (!(onLists.refused && declaresMoves)) result = onLists;
      }
      if (result.refused) return outcome(result);
      if (result.failed) {
        if (!isAuthored) return outcome(result);
        const onEmpty = attempt(() => {
          for (const name of fencedTables(sql)) db.exec(`DELETE FROM ${quote(name)}`);
        });
        if (onEmpty.refused) return outcome(onEmpty);
        // What stopped it on data is the message worth reading, not what stopped the retry.
        if (onEmpty.failed) return outcome(result);
        skipped.push(result.failed);
        opts.onSkipped?.(result.failed);
        continue;
      }
      if (!isAuthored) continue;
      passed += 1;
      declared.push(...declarationsOf(key, migration));
    }
  }
  // Judged against the tables of the end: a rebuild may be split over two migrations, its table away between them.
  const lostObjects = tracked.lost.flatMap(({ key, type, unique, name, forms }): LostObject[] => {
    const home = forms.find((f) => hasTable(f.table));
    return home ? [{ key, type, unique, name, table: home.table }] : [];
  });
  return { ...outcome(), ...(lostObjects.length > 0 ? { lostObjects } : {}) };
}

/** How one run of a migration ended: neither, when it ran and the fence passed it. */
type Attempt = Pick<ReplayOutcome, 'refused' | 'failed'>;

function declarationsOf(key: string, migration: SqlMigration): string[] {
  return [
    ...Object.entries(migration.moves ?? {}).map(([from, to]) => `${key} moves ${from} → ${to} (verified)`),
    ...Object.entries(migration.discards ?? {}).map(([target, why]) => `${key} discards ${target}: ${why}`),
  ];
}
