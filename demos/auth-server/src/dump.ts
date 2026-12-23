import { DUMP_OBJECTS_QUERY, dumpObjectsOf, isRuntimeTable, type DumpObjectRow, type ScopeDumpTable } from '@substrat-run/contracts';
import { isWireNonceTable } from '@substrat-run/kernel';
import type { SqlExec } from './introspect.js';

/**
 * A COMPLETE, byte-faithful dump of one issuer's SQLite (#590) — the read half of the
 * platform's data verbs (`/internal/export`), what makes an auth-server install
 * backed-up-reapable (#493), exportable, and movable between lineages
 * (`rebindScopeVertical`).
 *
 * Deliberately the OPPOSITE of `introspect.ts`: no redaction. A dump exists to rebuild
 * this issuer elsewhere, so the signing secret, password hashes, session tokens and JWKS
 * private keys MUST ride along — a dump with `[redacted]` cells restores into an issuer
 * whose every credential is broken. The control-plane route in front is the gate, the
 * auditor, and the default masker (staff-only, jurisdiction-checked), exactly as for
 * every other vertical's export.
 *
 * Mirrors the platform ScopeDO's `exportDump` (adapter-cloudflare scope-do.ts): every
 * issuer table with its DDL, indexes and positional rows. SQLite and the runtime own
 * their internal tables. KV and alarms expose names in sqlite_master but forbid SQL reads. The nonces
 * of signed platform calls stay behind too: they are this object's, not the issuer's data. Safe as
 * a consistent snapshot because the DO is single-threaded — no concurrent writer.
 */
export function exportDump(sql: SqlExec): ScopeDumpTable[] {
  const defs = sql
    .exec(
      `SELECT name, sql FROM sqlite_master
        WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND sql IS NOT NULL
        ORDER BY name`,
    )
    .toArray() as { name: string; sql: string }[];
  const objects = dumpObjectsOf(sql.exec(DUMP_OBJECTS_QUERY).toArray() as DumpObjectRow[]);
  // Filter by ownership before reading. Any failure reading an issuer table fails the entire export.
  return defs.filter(({ name }) => !isRuntimeTable(name) && !isWireNonceTable(name)).map(({ name, sql: ddl }) => {
    const cursor = sql.exec(`SELECT * FROM "${name}"`);
    const columns = cursor.columnNames;
    const rows = Array.from(cursor.raw(), (row) => {
      // The issuer uses JSON scalars. A blob would silently become {} on the wire.
      for (const cell of row) {
        if (cell === null || typeof cell === 'string') continue;
        if (typeof cell === 'number' && Number.isFinite(cell) && (!Number.isInteger(cell) || Number.isSafeInteger(cell))) continue;
        throw new Error(`Cannot export issuer table "${name}" without losing data in JSON`);
      }
      return row;
    });
    return { name, ddl, columns, rows, ...objects(name) };
  });
}
