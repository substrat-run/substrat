/**
 * The columns of a table a dump carries (K-84 sibling of the dump format): the ones the table stores.
 *
 * A generated column, `VIRTUAL` or `STORED`, is computed by the table's own DDL from the others, so
 * its value is never part of what a dump holds. A dump that named it could not be loaded: SQLite
 * refuses an `INSERT` that gives one a value. `pragma_table_xinfo` reports each column's `hidden`:
 * 0 an ordinary column, 1 a virtual table's hidden column, 2 a generated `VIRTUAL` one, 3 a
 * generated `STORED` one. Only 0 is dumped; 2 and 3 are left out on the way out and skipped on the way
 * in, so a dump taken before this rule still loads.
 */

/** The stored columns of the table named by the one parameter, in declaration order. */
export const STORED_COLUMNS_SQL = `SELECT name FROM pragma_table_xinfo(?) WHERE hidden = 0 ORDER BY cid`;

/** The generated columns (virtual or stored) of the table named by the one parameter. */
export const GENERATED_COLUMNS_SQL = `SELECT name FROM pragma_table_xinfo(?) WHERE hidden IN (2, 3)`;

/** The declared type of each column of the table named by the one parameter: what `integerKindOf` reads. */
export const COLUMN_TYPES_SQL = `SELECT name, type FROM pragma_table_xinfo(?)`;

/** A column list for a `SELECT`, each name quoted as an identifier. */
export const quotedColumnList = (columns: readonly string[]): string => columns.map((c) => `"${c.replace(/"/g, '""')}"`).join(', ');

/**
 * What a load does with a dumped table once the table's own DDL has been run: the columns it
 * inserts and how to cut each row to them. `pick` is null when the dump names no generated column,
 * so a row goes in as it is.
 */
export function withoutGeneratedColumns(
  columns: readonly string[],
  generated: Iterable<string>,
): { columns: string[]; pick: ((row: readonly unknown[]) => unknown[]) | null } {
  const skip = new Set(Array.from(generated, (g) => g.toLowerCase()));
  const keep = columns.flatMap((c, i) => (skip.has(c.toLowerCase()) ? [] : [i]));
  if (keep.length === columns.length) return { columns: [...columns], pick: null };
  return { columns: keep.map((i) => columns[i]!), pick: (row) => keep.map((i) => row[i]) };
}
