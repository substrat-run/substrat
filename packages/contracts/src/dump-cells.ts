import { isRuntimeTable } from './runtime-tables.js';

/**
 * What a dump's cell may be where the dump is written as JSON: text, a finite number or null.
 * SQLite also stores bytes, and a real may be infinite. JSON has no form for either (`{}` and
 * `null` are what it writes), so a copy holding one is refused where it would be written or sent,
 * and never written as something else. A dump handed on in process, or over a Durable Object call,
 * carries bytes as bytes and is not judged by this.
 */
export interface UncarriedCell {
  table: string;
  column: string;
  holds: 'bytes' | 'a number too large';
}

/**
 * A table no load takes: a runtime's own, and a search index with its shadow tables, which hold
 * bytes and are built again from the rows. Only a dump written before exports left them out has one.
 */
const isNeverLoaded = (name: string): boolean => isRuntimeTable(name) || name.toLowerCase().startsWith('_substrat_search_');

type CellTable = { name: string; columns?: readonly string[]; rows?: unknown };

function firstCell<T>(tables: readonly CellTable[], judge: (cell: unknown) => T | null): { table: string; column: string; found: T } | null {
  for (const t of tables) {
    if (!Array.isArray(t.rows) || isNeverLoaded(t.name)) continue;
    for (const row of t.rows as readonly unknown[][]) {
      for (let i = 0; i < row.length; i++) {
        const found = judge(row[i]);
        if (found !== null) return { table: nameOf(t.name), column: nameOf(t.columns?.[i]), found };
      }
    }
  }
  return null;
}

/** A name as a refusal may show it: a plain identifier, or `?` for anything else a dump calls itself. */
const nameOf = (name: string | undefined): string => (name !== undefined && /^[A-Za-z_]\w{0,127}$/.test(name) ? name : '?');

/** The first cell of `tables` JSON has no form for, or null. */
export function uncarriedCell(tables: readonly CellTable[]): UncarriedCell | null {
  const cell = firstCell(tables, (v) =>
    typeof v === 'object' && v !== null ? 'bytes' as const
    : typeof v === 'bigint' || (typeof v === 'number' && !Number.isFinite(v)) ? 'a number too large' as const
    : null);
  return cell && { table: cell.table, column: cell.column, holds: cell.found };
}

/** The refusal of a copy that meets `cell`. A reader across HTTP knows it by its shape (`isUncarriedCellMessage`). */
export function uncarriedCellMessage({ table, column, holds }: UncarriedCell): string {
  return `table "${table}", column "${column}" holds ${holds}, which a copy cannot carry yet`;
}

const NAME = '(\\?|[A-Za-z_]\\w{0,127})';
const UNCARRIED = new RegExp(`^table "${NAME}", column "${NAME}" holds (bytes|a number too large), which a copy cannot carry yet$`);

/** Whether `message` is exactly `uncarriedCellMessage`'s, so it may be shown as the platform's own sentence. */
export const isUncarriedCellMessage = (message: string): boolean => UNCARRIED.test(message);

const isBytes = (v: object): boolean => ArrayBuffer.isView(v) || Object.prototype.toString.call(v) === '[object ArrayBuffer]';

/**
 * Refuse a dump holding a cell no SQLite column can: an object that is not bytes, which is what
 * bytes become in JSON. Bound to a statement it would be stored as text, so it is not loaded.
 */
export function assertStorableCells(tables: readonly CellTable[]): void {
  const cell = firstCell(tables, (v) => (typeof v === 'object' && v !== null && !isBytes(v) ? true : null));
  if (cell) throw new Error(unstorableCellMessage(cell));
}

/** The refusal of a load that meets a value no column can hold. */
export function unstorableCellMessage({ table, column }: { table: string; column: string }): string {
  return `refusing this dump: table "${table}", column "${column}" holds a value no database column can hold, so it is not loaded. Nothing was changed.`;
}
