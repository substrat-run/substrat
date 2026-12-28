import { z } from 'zod';
import { isRuntimeTable } from './runtime-tables.js';

/**
 * ## A dump's cells as JSON
 *
 * SQLite stores text, integers, reals, null and bytes. A dump holds them as they are read: bytes as
 * a `Uint8Array` or an `ArrayBuffer`, and an integer a number cannot say (`IntegerKind`) as a `bigint`.
 * JSON has no form for those, nor for an infinite real, so where a dump is written as JSON (over HTTP,
 * in the backup store, in a pulled file) such a cell is written as a tag, an object of one key:
 *
 *   `{ "$bytes": "<base64>" }` · `{ "$int": "9007199254740993" }` · `{ "$real": "Infinity" | "-Infinity" }`
 *
 * No other cell is ever an object, so a tag cannot be mistaken for a value. A table with no tag is
 * written as it always was, `rows: [[…]]`. One with a tag is written `rows: { tagged: [[…]] }`: a
 * reader built before the tags expects a list there and refuses the dump, where it would otherwise
 * store the tag as text.
 *
 * `jsonTables` writes and `scopeDumpRows` (or `tablesFromJson`, where nothing is parsed) reads. A
 * dump handed on in process or over a Durable Object call carries its cells as they are.
 */
const plainRows = z.array(z.array(z.unknown()));

/** A dumped table's rows as JSON carries them, not read back: for a schema whose value is JSON again. */
export const scopeDumpRowsJson = z.union([plainRows, z.object({ tagged: plainRows })]);

/** A dumped table's rows, read back from JSON if that is where they come from. */
export const scopeDumpRows = scopeDumpRowsJson.transform(rowsFromJson).pipe(plainRows);

type Rows = unknown[][];
type RowsJson = Rows | { tagged: Rows };

const bytesOf = (v: object): Uint8Array | null =>
  ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
  : Object.prototype.toString.call(v) === '[object ArrayBuffer]' ? new Uint8Array(v as ArrayBuffer)
  : null;

const needsTag = (v: unknown): boolean =>
  (typeof v === 'object' && v !== null) || typeof v === 'bigint' || (typeof v === 'number' && !Number.isFinite(v));

function tag(cell: unknown): unknown {
  if (!needsTag(cell)) return cell;
  if (typeof cell === 'number') return { $real: String(cell) };
  if (typeof cell === 'bigint') return { $int: String(cell) };
  const bytes = bytesOf(cell as object);
  return bytes ? { $bytes: base64(bytes) } : cell;
}

function untag(cell: unknown): unknown {
  if (typeof cell !== 'object' || cell === null) return cell;
  const { $bytes, $int, $real } = cell as { $bytes?: unknown; $int?: unknown; $real?: unknown };
  if (typeof $bytes === 'string') return bytesFromBase64($bytes) ?? cell;
  if (typeof $int === 'string' && /^-?\d{1,19}$/.test($int) && BigInt.asIntN(64, BigInt($int)) === BigInt($int)) return BigInt($int);
  if ($real === 'Infinity' || $real === '-Infinity') return Number($real);
  // Not a tag this reader knows: left as it is, and refused where the dump is loaded.
  return cell;
}

/** `tables` as JSON carries them. A table with nothing to tag, or already written, is handed back as it is. */
export function jsonTables<T extends { rows: Rows }>(tables: readonly T[]): T[] {
  return tables.map((t) =>
    Array.isArray(t.rows) && t.rows.some((row) => row.some(needsTag)) ? { ...t, rows: { tagged: t.rows.map((row) => row.map(tag)) } as never } : t,
  );
}

/** Whether `jsonTables` tagged a cell of any of `tables`, which a reader built before the tags refuses. */
export const holdsTags = (tables: readonly { rows: unknown }[]): boolean => tables.some((t) => !Array.isArray(t.rows));

function rowsFromJson(rows: RowsJson): Rows {
  return Array.isArray(rows) ? rows : rows.tagged.map((row) => row.map(untag));
}

/** Tables read from JSON without a schema, their cells read back. */
export function tablesFromJson<T extends { rows: Rows }>(tables: readonly T[]): T[] {
  return tables.map((t) => {
    const rows = t.rows as RowsJson | undefined;
    return rows && !Array.isArray(rows) && Array.isArray(rows.tagged) ? { ...t, rows: rowsFromJson(rows) } : t;
  });
}

declare const btoa: (binary: string) => string;
declare const atob: (base64: string) => string;

/** In pieces, so a large cell does not blow the argument limit of `String.fromCharCode`. */
function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function bytesFromBase64(text: string): Uint8Array | null {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Which integers of a column a JavaScript number cannot say, by the column's declared type.
 *
 * - `large`: those past 2^53, which a number rounds. A smaller one is written back as a number, and the
 *   column makes it the integer it was.
 * - `any`: every integer. A column with no type (or `BLOB`, or a STRICT table's `ANY`) stores what it is
 *   given, and both SQLite drivers give a number as a real: `5` would come back as `5.0`.
 * - `null`: none. A text or a real column holds no integer.
 */
export type IntegerKind = 'large' | 'any' | null;

/** A column's `IntegerKind`, by SQLite's own rules of type affinity, in their order. */
export function integerKindOf(declaredType: string): IntegerKind {
  const type = declaredType.trim().toUpperCase();
  if (type.includes('INT')) return 'large';
  if (/CHAR|CLOB|TEXT/.test(type)) return null;
  if (type === '' || type.includes('BLOB') || type === 'ANY') return 'any';
  if (/REAL|FLOA|DOUB/.test(type)) return null;
  return 'large';
}

const needsBigInt = (n: number | bigint, kind: IntegerKind): boolean =>
  kind === 'any' || (kind === 'large' && (n > Number.MAX_SAFE_INTEGER || n < -Number.MAX_SAFE_INTEGER));

/** Rows read with every integer a `bigint`, as a dump carries them: a number wherever one says it. In place. */
export function plainIntegers<T extends unknown[]>(rows: T[], kinds: readonly IntegerKind[]): T[] {
  for (const row of rows) {
    for (let i = 0; i < row.length; i++) {
      const cell = row[i];
      if (typeof cell === 'bigint' && !needsBigInt(cell, kinds[i] ?? null)) row[i] = Number(cell);
    }
  }
  return rows;
}

/**
 * For a driver that reads every integer as a number: put back the ones a number does not say. Only
 * rows holding a whole number that may be one are read again, by `reread`: the same rows in the same
 * order, each doubted column as `exactIntegerColumns` selects it. A table with none costs no query.
 */
export function exactIntegers(
  rows: unknown[][],
  kinds: readonly IntegerKind[],
  reread: () => unknown[][],
  /** Cells before the first column, as a leading rowid. */
  lead = 0,
): unknown[][] {
  const doubted = kinds.flatMap((kind, i) => (kind ? [{ kind, i: i + lead }] : []));
  const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
  if (!rows.some((row) => doubted.some(({ kind, i }) => whole(row[i]) && needsBigInt(row[i] as number, kind)))) return rows;
  const exact = reread();
  if (exact.length !== rows.length) throw new Error(`a dump read ${rows.length} rows, and ${exact.length} when it read their integers`);
  for (const [n, row] of rows.entries()) {
    for (const { kind, i } of doubted) {
      const text = exact[n]![i];
      if (whole(row[i]) && typeof text === 'string' && needsBigInt(BigInt(text), kind)) row[i] = BigInt(text);
    }
  }
  return rows;
}

/** The column list `exactIntegers` reads again: a doubted column's integers as text, all else as it is read first. */
export const exactIntegerColumns = (columns: readonly string[], kinds: readonly IntegerKind[]): string =>
  columns
    .map((c, i) => {
      const name = `"${c.replace(/"/g, '""')}"`;
      return kinds[i] ? `CASE typeof(${name}) WHEN 'integer' THEN CAST(${name} AS TEXT) END` : name;
    })
    .join(', ');

/**
 * A statement and its bindings for a driver that binds no `bigint`: each is bound as text and cast to
 * the integer it is, where its parameter stands. `sql` names its parameters `?` or `?n`.
 */
export function withBigIntsAsText(sql: string, bindings: readonly unknown[]): { sql: string; bindings: unknown[] } {
  if (!bindings.some((b) => typeof b === 'bigint')) return { sql, bindings: bindings as unknown[] };
  let last = 0;
  return {
    sql: sql.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'|\?(\d*)/g, (token, n: string | undefined) => {
      if (n === undefined) return token;
      const at = n === '' ? last + 1 : Number(n);
      last = Math.max(last, at);
      return typeof bindings[at - 1] === 'bigint' ? `CAST(${token} AS INTEGER)` : token;
    }),
    bindings: bindings.map((b) => (typeof b === 'bigint' ? String(b) : b)),
  };
}

/**
 * A table no load takes: a runtime's own, and a search index with its shadow tables, which hold
 * bytes and are built again from the rows. Only a dump written before exports left them out has one.
 */
const isNeverLoaded = (name: string): boolean => isRuntimeTable(name) || name.toLowerCase().startsWith('_substrat_search_');

/** A name as a refusal may show it: a plain identifier, or `?` for anything else a dump calls itself. */
const nameOf = (name: string | undefined): string => (name !== undefined && /^[A-Za-z_]\w{0,127}$/.test(name) ? name : '?');

export interface CellPlace {
  table: string;
  column: string;
}

/**
 * The first cell of `tables` no SQLite column can hold, or null: an object that is not bytes, which
 * is what bytes became in JSON before they were tagged. Bound to a statement it would be stored as text.
 */
export function strayCell(tables: readonly { name: string; columns?: readonly string[]; rows?: unknown }[]): CellPlace | null {
  for (const t of tables) {
    if (!Array.isArray(t.rows) || isNeverLoaded(t.name)) continue;
    for (const row of t.rows as readonly unknown[][]) {
      const at = row.findIndex((v) => typeof v === 'object' && v !== null && bytesOf(v) === null);
      if (at >= 0) return { table: nameOf(t.name), column: nameOf(t.columns?.[at]) };
    }
  }
  return null;
}

/** Refuse a dump holding a value no column can, before any of it is loaded. */
export function assertStorableCells(tables: Parameters<typeof strayCell>[0]): void {
  const cell = strayCell(tables);
  if (cell) throw new Error(strayCellMessage(cell));
}

/** The refusal of a load that meets a value no column can hold. */
export function strayCellMessage({ table, column }: CellPlace): string {
  return `refusing this dump: table "${table}", column "${column}" holds a value no database column can hold, so it is not loaded. Nothing was changed.`;
}

type Dump<T> = { tables: T[]; stores?: { tables: T[] }[] };

const mapDump = <T extends { rows: Rows }, D extends Dump<T>>(dump: D, tables: (t: readonly T[]) => T[]): D => ({
  ...dump,
  tables: tables(dump.tables),
  ...(dump.stores ? { stores: dump.stores.map((s) => ({ ...s, tables: tables(s.tables) })) } : {}),
});

/** A whole dump, its scope stores included, as JSON carries it (`jsonTables`). */
export const jsonDump = <T extends { rows: Rows }, D extends Dump<T>>(dump: D): D => mapDump<T, D>(dump, jsonTables);

/** A whole dump read from JSON without a schema, its cells read back (`tablesFromJson`). */
export const dumpFromJson = <T extends { rows: Rows }, D extends Dump<T>>(dump: D): D => mapDump<T, D>(dump, tablesFromJson);
