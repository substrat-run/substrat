/**
 * Whether `main` holds a table named `name` — a plain, virtual or shadow table, as `sqlite_master`'s
 * `type = 'table'` counts them, and never a view; and named exactly so, case included, as
 * `sqlite_master`'s `name = ?` compares (the pragma itself finds a name in any case). A lookup by
 * name, so it reads one row, or none when there is no such table. `test/table-exists.test.ts`
 * holds it to the `sqlite_master` answer.
 *
 * Not `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`: `sqlite_master` has no index,
 * so that reads every object in the schema (each table, index and trigger, five per search index)
 * on every call, and a Durable Object bills each row read. A scope asked it several times on every
 * wake and every sweeper visit, which made it nearly all the rows an idle scope read.
 */
export const TABLE_EXISTS_SQL = `SELECT 1 FROM pragma_table_list(?1) WHERE schema = 'main' AND type <> 'view' AND name = ?1`;

/** The scan {@link TABLE_EXISTS_SQL} replaces, for a runtime that does not authorize the pragma. */
export const TABLE_EXISTS_SCAN_SQL = `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`;

/**
 * Whether this runtime authorizes `pragma_table_list`: unknown until the first lookup. Workerd does,
 * as a Durable Object; a runtime implementing the same storage API may not (celld refuses it as "not
 * authorized"), and there the lookup reads `sqlite_master` as it did before, with the same answer.
 */
let pragmaAuthorized: boolean | undefined;

/** {@link TABLE_EXISTS_SQL} over anything with a synchronous `exec`. */
export function tableExists(sql: { exec(query: string, ...params: unknown[]): { toArray(): unknown[] } }, name: string): boolean {
  if (pragmaAuthorized !== false) {
    try {
      const found = sql.exec(TABLE_EXISTS_SQL, name).toArray().length > 0;
      pragmaAuthorized = true;
      return found;
    } catch (err) {
      // Only the runtime's refusal to authorize the pragma, and only before it has once allowed it.
      if (pragmaAuthorized === true || !/not authorized/i.test(String(err))) throw err;
      pragmaAuthorized = false;
    }
  }
  return sql.exec(TABLE_EXISTS_SCAN_SQL, name).toArray().length > 0;
}
