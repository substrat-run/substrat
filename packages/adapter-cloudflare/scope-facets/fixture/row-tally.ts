/**
 * The rows a Durable Object's storage writes, by table: each statement's cursor `rowsWritten` (what the
 * platform bills, index entries included), under the table the statement writes, and each key put or
 * deleted, under `(kv)`. The fixture's own keys (`fixture:`) are left out. Used by the fixture's facet
 * and, in the test's own isolate, on the object form, so the two are counted the same way.
 */

/** The table a write statement names; anything else is counted under `(other)`. */
const TARGET = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`[]?([\w.]+)/i;

export interface RowTally {
  /** Rows written so far, by table, only the tables written to. */
  read(): Record<string, number>;
  /** Put the storage's own methods back. */
  stop(): void;
}

export function tallyRows(storage: DurableObjectStorage): RowTally {
  const seen: { table: string; cursor: { readonly rowsWritten: number } }[] = [];
  let keys = 0;
  const count = (key: unknown) => {
    for (const k of typeof key === 'string' ? [key] : Array.isArray(key) ? key : key && typeof key === 'object' ? Object.keys(key) : []) {
      if (typeof k === 'string' && !k.startsWith('fixture:')) keys += 1;
    }
  };
  const sql = storage.sql;
  const exec = sql.exec;
  sql.exec = function (query: string, ...bindings: unknown[]) {
    const cursor = exec.call(sql, query, ...bindings);
    seen.push({ table: TARGET.exec(query)?.[1] ?? '(other)', cursor });
    return cursor;
  } as typeof sql.exec;
  const patched: [object, string, unknown][] = [];
  const wrap = (target: object, method: string) => {
    const original = (target as Record<string, (...a: unknown[]) => unknown>)[method]!;
    patched.push([target, method, original]);
    (target as Record<string, unknown>)[method] = (...a: unknown[]) => (count(a[0]), original.apply(target, a));
  };
  for (const method of ['put', 'delete']) wrap(storage, method);
  for (const method of ['put', 'delete']) wrap(storage.kv, method);
  return {
    read() {
      const out: Record<string, number> = {};
      for (const { table, cursor } of seen) if (cursor.rowsWritten > 0) out[table] = (out[table] ?? 0) + cursor.rowsWritten;
      if (keys > 0) out['(kv)'] = keys;
      return out;
    },
    stop() {
      sql.exec = exec;
      for (const [target, method, original] of patched) (target as Record<string, unknown>)[method] = original;
    },
  };
}
