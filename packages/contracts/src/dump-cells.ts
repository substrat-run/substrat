import { z } from 'zod';
import { isRuntimeTable } from './runtime-tables.js';

/**
 * ## A dump's cells as JSON
 *
 * SQLite stores text, integers, reals, null and bytes. A dump holds them as they are read: bytes as
 * a `Uint8Array` or an `ArrayBuffer`. JSON has no form for bytes, nor for an infinite real, so where
 * a dump is written as JSON (over HTTP, in the backup store, in a pulled file) such a cell is written
 * as a tag, an object of one key:
 *
 *   `{ "$bytes": "<base64>" }` · `{ "$real": "Infinity" | "-Infinity" }`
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

const needsTag = (v: unknown): boolean => (typeof v === 'object' && v !== null) || (typeof v === 'number' && !Number.isFinite(v));

function tag(cell: unknown): unknown {
  if (!needsTag(cell)) return cell;
  if (typeof cell === 'number') return { $real: String(cell) };
  const bytes = bytesOf(cell as object);
  return bytes ? { $bytes: base64(bytes) } : cell;
}

function untag(cell: unknown): unknown {
  if (typeof cell !== 'object' || cell === null) return cell;
  const { $bytes, $real } = cell as { $bytes?: unknown; $real?: unknown };
  if (typeof $bytes === 'string') return bytesFromBase64($bytes) ?? cell;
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
