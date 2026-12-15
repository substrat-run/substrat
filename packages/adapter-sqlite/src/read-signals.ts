/**
 * Signals for reads on the node host (#4591, RFC live-client §4): one connection, watched. Every
 * statement a scope's connection or the directory runs is judged by its text (`StatementTables`): a
 * write notes the tables it could change, and a read being recorded collects the tables it names.
 *
 * Only a host with signals on wraps its connections, so a host without them runs better-sqlite3 as it
 * always did. The notes are in memory and cover this process alone: a second process writing the same
 * files is a write these notes never see, which is why a host run as several processes leaves signals
 * off and its pages poll.
 */
import type Database from 'better-sqlite3';
import { EVERY_TABLE, recordStatement, StatementTables, type ReadRecord, type SchemaRow, type TableSet } from '@substrat-run/kernel';

/** Transaction control: the run's own bracket, never a write to a table. */
const TRANSACTION_CONTROL = /^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

/** What a watched connection tells its host. */
export interface ConnectionWatch {
  /** A write is about to change `tables` (every table, for a schema change). */
  wrote(tables: TableSet): void;
  /** The read being recorded now, or null. */
  recording(): ReadRecord | null;
}

/** A connection whose statements are judged (`watchConnection`). */
export interface WatchedConnection {
  /** The connection to run statements on: every statement through it is seen. */
  readonly db: Database.Database;
  /** The judge, whose schema tells which kernel tables hold rows that expire. */
  readonly tables: StatementTables;
}

/**
 * Wrap `raw` so every statement prepared or run on it is seen. Table names carry `prefix`, so the
 * directory's tables (`directory:`) are never taken for a scope's own.
 */
export function watchConnection(raw: Database.Database, prefix: string, watch: ConnectionWatch): WatchedConnection {
  const tables = new StatementTables(() => raw.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master').all() as SchemaRow[]);
  const named = (set: TableSet): TableSet => (set === EVERY_TABLE || prefix === '' ? set : new Set([...set].map((t) => prefix + t)));
  /** Before a statement runs: note what it writes, record what it reads. Returns whether it changes the schema. */
  const seeing = (source: string, bindings: readonly unknown[]): boolean => {
    if (TRANSACTION_CONTROL.test(source)) return false;
    const seen = tables.of(source);
    if (seen.write) watch.wrote(named(seen.written));
    const record = watch.recording();
    if (record !== null) recordStatement(record, named(seen.read), seen.marks, bindings);
    return seen.ddl;
  };
  const statement = (stmt: Database.Statement): Database.Statement => {
    const source = stmt.source;
    const wrapped: Database.Statement = new Proxy(stmt, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== 'function') return value;
        const fn = value as (...args: unknown[]) => unknown;
        if (prop === 'run' || prop === 'get' || prop === 'all' || prop === 'iterate') {
          return (...args: unknown[]) => {
            const ddl = seeing(source, args);
            try {
              return fn.apply(target, args);
            } finally {
              if (ddl) tables.forget();
            }
          };
        }
        // `pluck`, `raw`, `bind` and the rest answer the statement itself: answer the wrapper instead.
        return (...args: unknown[]) => {
          const out = fn.apply(target, args);
          return out === target ? wrapped : out;
        };
      },
    });
    return wrapped;
  };
  const db: Database.Database = new Proxy(raw, {
    get(target, prop) {
      if (prop === 'prepare') return (source: string) => statement(target.prepare(source));
      if (prop === 'exec') {
        return (source: string) => {
          const ddl = seeing(source, []);
          try {
            target.exec(source);
          } finally {
            if (ddl) tables.forget();
          }
          return db;
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { db, tables };
}

/**
 * Whether any of `tables` (with `prefix`) is a kernel table on `connection` holding a row that expires
 * after `at` (RFC live-client §5): a check that read it can change with time alone.
 */
export function expiresAfter(connection: WatchedConnection, raw: Database.Database, prefix: string, tables: TableSet, at: string): boolean {
  for (const table of connection.tables.schema().expiring) {
    if (tables !== EVERY_TABLE && !tables.has(prefix + table)) continue;
    const quoted = '"' + table.replaceAll('"', '""') + '"';
    if (raw.prepare(`SELECT 1 FROM ${quoted} WHERE expires_at > ? LIMIT 1`).get(at) !== undefined) return true;
  }
  return false;
}
