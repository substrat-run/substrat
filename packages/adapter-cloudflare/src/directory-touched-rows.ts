/**
 * Which rows a unit changed, for a unit whose statements do not say (a kernel unit over `SwitchSql`, an
 * `UPDATE` of every entry of a move): the rows it may write, read before and after. A cut-over tenant's
 * object records the changed keys owed to the directory (K-68 step 3e, `directory-cutover.ts`). The sets
 * are small by construction, one scope's or one app's rows, never a whole table's.
 */
import { mirrorKeyColumns } from './directory-mirror.js';

/** A store a unit writes: its SQL, and the keys it wrote where they are recorded. */
export interface TouchStore {
  sql: SqlStorage;
  touched?(table: string, key: readonly string[]): void;
}

/** The rows of one table a unit may write. */
export interface RowsOf {
  table: string;
  where: string;
  params: readonly string[];
}

/** Run `unit`, then name every row of `sets` it wrote, changed or removed. Reads nothing where no one records keys. */
export function touchedBy<T>(store: TouchStore, sets: readonly RowsOf[], unit: () => T): T {
  const touched = store.touched;
  if (!touched) return unit();
  const read = (s: RowsOf): Map<string, string> => {
    const keys = mirrorKeyColumns(store.sql, s.table);
    const rows = store.sql.exec(`SELECT * FROM ${s.table} WHERE ${s.where}`, ...s.params).toArray();
    return new Map(rows.map((r) => [JSON.stringify(keys.map((k) => r[k])), JSON.stringify(r)]));
  };
  const before = sets.map(read);
  const out = unit();
  sets.forEach((s, i) => {
    const after = read(s);
    for (const key of new Set([...before[i]!.keys(), ...after.keys()])) {
      if (before[i]!.get(key) !== after.get(key)) touched(s.table, JSON.parse(key) as string[]);
    }
  });
  return out;
}
