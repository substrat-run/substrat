import { LEFT_COPY_BEGUN, LEFT_COPY_KEYED, leftCopySeat, leftCopyValue } from '@substrat-run/contracts';
import { isSearchIndexTable } from '@substrat-run/kernel';

/**
 * Track B (scope-facets.md §7): what the rows of a left copy are, for the door that empties it. A left copy is the
 * scope begun a second time, in its old object, by a way back that was given up. What beginning a scope writes is placed
 * in contracts (`LEFT_COPY_BEGUN`, `LEFT_COPY_KEYED`). A table not placed is a person's, or not known, as soon as it
 * holds one row: every event, job run, upload and attachment, and every row of a module's own table.
 */

/** Why a left copy with rows beginning a scope does not write is not emptied. */
export const LEFT_COPY_OTHER = (other: readonly { table: string; rows: number }[]): string =>
  `it holds rows that beginning a scope does not write (${other.map((o) => `${o.table}: ${o.rows}`).join(', ')})`;

type Rows = { table: string; rows: number }[];
type LeftRow = { table: string; key: string; value: string | null; gone: boolean };

/** Sort the rows of every table in `names`. `read` runs one statement and answers its rows. */
export function sortLeftCopy(
  names: readonly string[], scopeId: string, read: (sql: string) => Record<string, unknown>[],
): { tables: Rows; other: Rows; keyed: LeftRow[] } {
  const tables: Rows = [];
  const other: Rows = [];
  const keyed: LeftRow[] = [];
  for (const table of names) {
    // A text index holds rows of its content table's alone, which is counted itself.
    if (isSearchIndexTable(table)) continue;
    const columns = LEFT_COPY_KEYED[table];
    const found = columns ? read(`SELECT * FROM "${table}"`) : null;
    const rows = found ? found.length : Number(read(`SELECT COUNT(*) AS c FROM "${table}"`)[0]!['c']);
    if (rows === 0) continue;
    tables.push({ table, rows });
    if (LEFT_COPY_BEGUN.includes(table)) continue;
    const directory = (found ?? []).filter((r) => table !== '_substrat_tuples' || leftCopySeat(scopeId, r));
    for (const r of directory) keyed.push({ table, key: JSON.stringify(columns!.map((c) => r[c])), value: leftCopyValue(table, r), gone: r['revoked_at'] != null });
    if (rows > directory.length) other.push({ table, rows: rows - directory.length });
  }
  return { tables, other, keyed };
}
