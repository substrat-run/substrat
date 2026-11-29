/**
 * The pieces a paged directory restore stages one RPC each (#3494).
 *
 * A stored copy's pages are about `SCOPE_DUMP_PAGE_MAX_BYTES` of cells by construction (#2868),
 * but a copy written before pages existed is one page holding the whole directory, and a page
 * may be read from a store that sized its pages differently. So every page is cut again here: no
 * piece carries more than `RESTORE_CHUNK_MAX_BYTES` of cells by `rowBytes`' estimate (which is over,
 * never under), well inside the 32 MiB an RPC carries. A single row larger than that travels
 * alone, as the export pages it. A table may span pieces; each piece keeps the table's DDL and
 * columns, which is what the stage holds every later piece of it to.
 */
import type { ScopeDumpTable } from '@substrat-run/contracts';
import { rowBytes } from './scope-do.js';

/** The most cells, by `rowBytes`' estimate, one staged piece carries. */
export const RESTORE_CHUNK_MAX_BYTES = 8 * 1024 * 1024;

export function restoreChunksOf(page: readonly ScopeDumpTable[], maxBytes = RESTORE_CHUNK_MAX_BYTES): ScopeDumpTable[][] {
  const chunks: ScopeDumpTable[][] = [];
  let current: ScopeDumpTable[] = [];
  let bytes = 0;
  const flush = () => {
    if (current.length > 0) chunks.push(current);
    current = [];
    bytes = 0;
  };
  for (const table of page) {
    let fragment: ScopeDumpTable = { ...table, rows: [] };
    current.push(fragment);
    for (const row of table.rows) {
      const size = rowBytes(row);
      if (bytes > 0 && bytes + size > maxBytes) {
        flush();
        fragment = { ...table, rows: [] };
        current.push(fragment);
      }
      fragment.rows.push(row);
      bytes += size;
    }
  }
  flush();
  return chunks;
}
