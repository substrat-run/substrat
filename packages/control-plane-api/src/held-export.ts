import type { ScopeDumpChange, ScopeDumpPageTable, ScopeDumpTable, ScopeId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { transferScope, type TransferEnds, type TransferOptions } from './vertical-client.js';

/**
 * How much scope data one scope's export file holds. An export answers one JSON value, so it is held
 * whole here, in an isolate every caller shares. The most a deployment could ever hand over in one
 * call was a Durable Object RPC message, 32 MiB, so this refuses next to nothing that exported before.
 */
export const EXPORT_MAX_BYTES = 32 * 1024 * 1024;

/**
 * The same for a tenant's file, every scope in it together: the rows and the JSON text written from
 * them are both held, so twice this is the isolate's whole 128 MB and no larger file was ever answered.
 */
export const TENANT_EXPORT_MAX_BYTES = 64 * 1024 * 1024;

/** What one export file holds so far: shared by every scope read into it (a tenant's export). */
export interface ExportBudget {
  bytes: number;
  readonly max: number;
}

export const exportBudget = (max: number = EXPORT_MAX_BYTES): ExportBudget => ({ bytes: 0, max });

/** About what a cell weighs held here: its text; a number at most 8; bytes, the base64 they are written as. */
const cellSize = (cell: unknown): number => {
  if (typeof cell === 'string') return cell.length;
  if (cell === null || cell === undefined) return 1;
  // Bytes an older app lost to JSON, as a search index of its own may hold: `{}`.
  if (typeof cell === 'object') return Math.ceil(((cell as Uint8Array).byteLength ?? 0) / 3) * 4;
  // A `bigint` goes out tagged: its digits in `{"$int":""}`.
  if (typeof cell === 'bigint') return String(cell).length + 11;
  return Math.min(8, String(cell).length);
};
const rowSize = (row: readonly unknown[]): number => row.reduce<number>((n, cell) => n + cellSize(cell), 0);

/** Count tables read whole into the file, or refuse what would take it past its size. `what` names them. */
export function weighExport(budget: ExportBudget, tables: readonly ScopeDumpTable[], what: string): void {
  budget.bytes += tables.reduce((n, t) => n + t.rows.reduce((m, row) => m + rowSize(row), 0), 0);
  if (budget.bytes > budget.max) throw new ControlPlaneError(413, `with ${what} the export is too large for one file, which holds ${budget.max / 1024 ** 2} MiB of data`);
}

/** `source` without the verbs that open a capture. */
const quietly = (source: TransferEnds['source']): TransferEnds['source'] => ({
  exportScope: (...args) => source.exportScope(...args),
  exportScopeStamped: (...args) => source.exportScopeStamped(...args),
  exportScopePage: async (...args) => (typeof source.exportScopePage === 'function' ? source.exportScopePage(...args) : 'predates'),
});

type HeldTable = Omit<ScopeDumpPageTable, 'rows' | 'rowids'> & {
  /** Keyed by the rowid the row has at the source; by its place, for a table read without rowids. */
  rows: Map<number, unknown[]>;
};

/**
 * A scope's tables for an export, read a page at a time (#2450), never whole: asked for whole, a
 * scope larger than its object's memory resets the object, and every request it was serving with it.
 *
 * The pages and the writes caught meanwhile are applied here as a destination's stage applies them,
 * so the export is true at one moment however busy the scope is. Past `budget` it is refused (413)
 * with the copy ended at the source. A deployment that predates the paged verbs is read whole.
 */
export async function readScopeForExport(
  source: TransferEnds['source'],
  from: ScopeId,
  budget: ExportBudget,
  opts: Pick<TransferOptions, 'retry'> & {
    /**
     * Read at a quiet moment, opening no capture: a capture writes to the source, and a kept copy is
     * fenced on having taken no write.
     */
    quiet?: boolean;
  } = {},
): Promise<ScopeDumpTable[]> {
  let held = new Map<string, HeldTable>();
  let bytes = 0;
  const weigh = (delta: number): void => {
    bytes += delta;
    if (budget.bytes + bytes <= budget.max) return;
    throw new ControlPlaneError(
      413,
      `scope ${from} is too large to export as one file, which holds ${budget.max / 1024 ** 2} MiB of data. ` +
        'Take a backup of it instead: a backup is written a page at a time, whatever the size.',
    );
  };
  const drop = (table: HeldTable, rowid: number): void => {
    const was = table.rows.get(rowid);
    if (was && table.rows.delete(rowid)) weigh(-rowSize(was));
  };
  const put = (table: HeldTable, rowid: number, row: unknown[]): void => {
    // Set over the old row, not after it, so a changed row keeps its place.
    const was = table.rows.get(rowid);
    table.rows.set(rowid, row);
    weigh(rowSize(row) - (was ? rowSize(was) : 0));
  };
  const tableOf = ({ rows: _, rowids: __, ...t }: ScopeDumpPageTable): HeldTable => {
    let table = held.get(t.name);
    if (!table) held.set(t.name, (table = { ...t, rows: new Map() }));
    return table;
  };
  const take = (fragment: ScopeDumpPageTable): void => {
    const table = tableOf(fragment);
    fragment.rows.forEach((row, i) => put(table, fragment.rowids ? fragment.rowids[i]! : table.rows.size, row));
  };
  const dest: TransferEnds['dest'] = {
    stageScopePage: async (_into: ScopeId, _stageId: string, _seq: number, tables: ScopeDumpPageTable[]) => {
      tables.forEach(take);
      return { staged: true };
    },
    stageScopeChanges: async (_into: ScopeId, _stageId: string, _seq: number, tables: ScopeDumpChange[]) => {
      for (const { deleted, ...change } of tables) {
        const table = tableOf(change);
        // A change without rowids is its table whole, as it now is.
        if (!change.rowids) for (const rowid of [...table.rows.keys()]) drop(table, rowid);
        for (const rowid of deleted) drop(table, rowid);
        take(change);
      }
      return { staged: true };
    },
    // A copy that starts again, or stops, leaves nothing behind.
    discardStagedScope: async () => {
      held = new Map();
      bytes = 0;
    },
  };
  const { dump } = await transferScope(opts.quiet ? quietly(source) : source, dest, { from }, { ...(opts.retry ? { retry: opts.retry } : {}), stamp: false });
  // One page, or a deployment that only answers whole: it never passed the stage above.
  if (Array.isArray(dump)) for (const t of dump) take(t);
  budget.bytes += bytes;
  return [...held.values()].map(({ rows, ...t }) => ({ ...t, rows: [...rows.values()] }));
}
