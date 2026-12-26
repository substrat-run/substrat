/**
 * Rows read and written per table, counted from each statement's own cursor (`rowsRead`,
 * `rowsWritten`: the values a Durable Object bills, index entries included). For budget tests that
 * hold what one pass of something costs, table by table, so a failure names the table that grew.
 *
 * A statement is put on the first table it names after FROM, INTO, UPDATE or JOIN (a table-valued
 * PRAGMA function counts as `pragma`). Good enough to tell one table's scan from another's; a
 * statement reading two tables is put on the first.
 */
import { runInDurableObject } from 'cloudflare:test';

export interface Statement {
  readonly query: string;
  readonly cursor: { readonly rowsRead: number; readonly rowsWritten: number };
}

export type RowsByTable = Record<string, { read: number; written: number }>;

/** The table a statement is put on. */
export function tableOf(query: string): string {
  const q = query.replace(/\s+/g, ' ');
  if (/\bpragma_[a-z_]+\s*\(/i.test(q) && !/\b(FROM|INTO|UPDATE|JOIN)\s+(?!pragma_)["`]?[A-Za-z_]/i.test(q)) return 'pragma';
  const m = /\b(?:FROM|INTO|UPDATE|JOIN)\s+(?:main\.)?["`]?([A-Za-z_][A-Za-z0-9_]*)/i.exec(q);
  return m ? m[1]! : '(none)';
}

/** Sum statements by table, leaving out tables neither read nor written. */
export function byTable(statements: readonly Statement[]): RowsByTable {
  const out: RowsByTable = {};
  for (const s of statements) {
    const { rowsRead: read, rowsWritten: written } = s.cursor;
    if (read === 0 && written === 0) continue;
    const t = (out[tableOf(s.query)] ??= { read: 0, written: 0 });
    t.read += read;
    t.written += written;
  }
  return out;
}

/** The statements that read or wrote most, for a failure message. */
export function worst(statements: readonly Statement[], n = 8): string {
  return [...statements]
    .sort((a, b) => b.cursor.rowsRead + b.cursor.rowsWritten - (a.cursor.rowsRead + a.cursor.rowsWritten))
    .slice(0, n)
    .filter((s) => s.cursor.rowsRead + s.cursor.rowsWritten > 0)
    .map((s) => `${s.cursor.rowsRead}r ${s.cursor.rowsWritten}w  ${s.query.replace(/\s+/g, ' ').trim().slice(0, 140)}`)
    .join('\n');
}

/**
 * Count every statement the object behind `stub` runs on its `SqlStorage` until `stop` is called.
 * The patch is on the instance's own handle, so it sees what the object runs through every wrapper.
 */
export async function countRows(stub: DurableObjectStub): Promise<{ statements: Statement[]; stop: () => Promise<void> }> {
  const statements: Statement[] = [];
  let stop!: () => Promise<void>;
  await runInDurableObject(stub, (_instance, state) => {
    const sql = state.storage.sql;
    const exec = sql.exec.bind(sql);
    sql.exec = ((query: string, ...bindings: unknown[]) => {
      const cursor = exec(query, ...bindings);
      statements.push({ query, cursor });
      return cursor;
    }) as typeof sql.exec;
    stop = () => runInDurableObject(stub, () => void (sql.exec = exec));
  });
  return { statements, stop };
}

/**
 * Every table over its budget, as one line each naming the table, or none. A table missing from
 * `budget` may read and write nothing.
 */
export function overBudget(actual: RowsByTable, budget: RowsByTable): string[] {
  const out: string[] = [];
  for (const [table, rows] of Object.entries(actual)) {
    const b = budget[table] ?? { read: 0, written: 0 };
    if (rows.read > b.read) out.push(`${table}: ${rows.read} rows read, budget ${b.read}`);
    if (rows.written > b.written) out.push(`${table}: ${rows.written} rows written, budget ${b.written}`);
  }
  return out;
}
