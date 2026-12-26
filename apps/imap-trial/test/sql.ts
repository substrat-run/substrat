import Database from 'better-sqlite3';
import type { Sql } from '../src/sql-attempts.js';

/** A better-sqlite3 database as the `Sql` a Durable Object hands: `exec` runs it and gives back the rows. */
export function memorySql(): Sql {
  const db = new Database(':memory:');
  return {
    exec: (query, ...bindings) => {
      const stmt = db.prepare(query);
      // Run now, as a Durable Object's `exec` does, not when the rows are read.
      const rows = stmt.reader ? (stmt.all(...bindings) as never[]) : (stmt.run(...bindings), []);
      return { toArray: () => rows };
    },
  };
}
