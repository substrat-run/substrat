/**
 * Whether `main` holds a table named `name` — a plain, virtual or shadow table, as `sqlite_master`'s
 * `type = 'table'` counts them, and never a view. A lookup by name, so it reads one row, or none
 * when there is no such table.
 *
 * Not `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`: `sqlite_master` has no index,
 * so that reads every object in the schema (each table, index and trigger, five per search index)
 * on every call, and a Durable Object bills each row read. A scope asked it several times on every
 * wake and every sweeper visit, which made it nearly all the rows an idle scope read.
 */
export const TABLE_EXISTS_SQL = `SELECT 1 FROM pragma_table_list(?) WHERE schema = 'main' AND type <> 'view'`;

/** {@link TABLE_EXISTS_SQL} over anything with a synchronous `exec`. */
export function tableExists(sql: { exec(query: string, ...params: unknown[]): { toArray(): unknown[] } }, name: string): boolean {
  return sql.exec(TABLE_EXISTS_SQL, name).toArray().length > 0;
}
