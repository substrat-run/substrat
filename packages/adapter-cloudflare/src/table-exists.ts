/**
 * Whether `main` holds a table named `name`, by asking for its columns: one by-name lookup, which
 * reads no row (`LIMIT 1` stops at the first column, and the pragma reads the schema SQLite already
 * holds, not a table). Every runtime that serves a Durable Object's storage API authorizes
 * `pragma_table_info` — workerd, and celld, which refuses `pragma_table_list`.
 *
 * Not `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`: `sqlite_master` has no index,
 * so that reads every object in the schema (each table, index and trigger, five per search index)
 * on every call, and a Durable Object bills each row read. A scope asked it several times on every
 * wake and every sweeper visit, which made it nearly all the rows an idle scope read.
 *
 * Where the two differ, and why no caller can see it (`test/table-exists.test.ts` holds both):
 * - **Letter case.** The pragma finds a name in any case; `name = ?` does not. Settled here: a name
 *   with a capital letter is refused, so the lookup is only ever asked the way `sqlite_master` would
 *   compare it. Every caller names a fixed lowercase table.
 * - **A view.** The pragma answers for a view too. Every caller names a table only the platform
 *   creates, and it never creates one as a view; module SQL cannot create any object under a
 *   `_substrat_` name, in any case (the kernel's spine guard refuses it), so no such view exists.
 * Plain, virtual and shadow tables, an absent name, and a table created earlier in the same
 * transaction answer as `sqlite_master` does.
 */
export const TABLE_EXISTS_SQL = `SELECT 1 FROM pragma_table_info(?1, 'main') LIMIT 1`;

/** {@link TABLE_EXISTS_SQL} over anything with a synchronous `exec`. */
export function tableExists(sql: { exec(query: string, ...params: unknown[]): { toArray(): unknown[] } }, name: string): boolean {
  if (name !== name.toLowerCase()) throw new Error(`tableExists: '${name}' is not a lowercase table name`);
  return sql.exec(TABLE_EXISTS_SQL, name).toArray().length > 0;
}
