/**
 * Rows written per table, as the platform's Durable Object bill counts them (index entries included),
 * read in workerd: every statement run through `SqlStorage.exec` is wrapped, and its cursor's
 * `rowsWritten` is read once the work is over. A key written through `storage.put`/`delete` is one row
 * of the object's key-value table, counted as `kv`. Used by the budget tests: one idle pass, per table,
 * so a write that creeps back names its table in the failure.
 *
 * Patches the prototype, so it sees every object in the isolate. Tables are told apart by the object
 * they live in (`scope`, `control-plane` or `other`), found once per object from its own schema.
 * JavaScript with its types beside it (`rows-written.d.mts`), as `timeout-policy.mjs` is, so a package
 * whose tsconfig roots at its own directory can import it.
 */

const WRITE = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`]?([\w.]+)/i;

/** @param {() => { sql: SqlStorage; put: unknown }} storageOf */
export function countRowsWritten(storageOf) {
  const sample = storageOf();
  const sqlProto = Object.getPrototypeOf(sample.sql);
  const storageProto = Object.getPrototypeOf(sample);
  /** @type {{ tag: string; sql: string; cursor: { rowsWritten: number } }[]} */
  const kept = [];
  /** @type {Record<string, number>} */
  const kv = {};
  const tags = new WeakMap();
  const originalExec = sqlProto.exec;
  const originalKv = new Map();

  const tagOf = (sql) => {
    let tag = tags.get(sql);
    if (!tag) {
      const has = (name) => originalExec.call(sql, `SELECT 1 AS one FROM sqlite_master WHERE name = ?`, name).toArray().length > 0;
      tag = has('_substrat_outbox') ? 'scope' : has('_substrat_admin_log') ? 'control-plane' : 'other';
      tags.set(sql, tag);
    }
    return tag;
  };

  sqlProto.exec = function (...args) {
    const cursor = originalExec.apply(this, args);
    const text = String(args[0]);
    if (WRITE.test(text) || /^\s*(WITH|PRAGMA|CREATE|ALTER|DROP)/i.test(text)) kept.push({ tag: tagOf(this), sql: text, cursor });
    return cursor;
  };

  for (const name of ['put', 'delete']) {
    const original = storageProto[name];
    originalKv.set(name, original);
    storageProto[name] = function (...args) {
      const keys = name === 'put'
        ? (typeof args[0] === 'string' ? [args[0]] : Object.keys(args[0]))
        : Array.isArray(args[0]) ? args[0] : [String(args[0])];
      for (const key of keys) {
        // Ids in a key are not the fact; the key's kind is.
        const kind = `kv:${key.replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<id>').replace(/\d{6,}/g, '<n>')}`;
        kv[kind] = (kv[kind] ?? 0) + 1;
      }
      return original.apply(this, args);
    };
  }

  const rowsOf = (k) => {
    try {
      return k.cursor.rowsWritten;
    } catch {
      return 0;
    }
  };
  const tableOf = (text) => text.match(WRITE)?.[1] ?? '(ddl or other)';

  return {
    total() {
      const out = { ...kv };
      for (const k of kept) {
        const rows = rowsOf(k);
        if (rows === 0) continue;
        const key = `${k.tag}:${tableOf(k.sql)}`;
        out[key] = (out[key] ?? 0) + rows;
      }
      return out;
    },
    statements(limit = 20) {
      const by = new Map();
      for (const k of kept) {
        const rows = rowsOf(k);
        if (rows === 0) continue;
        const sql = k.sql.replace(/\s+/g, ' ').trim().slice(0, 160);
        const e = by.get(sql) ?? { table: `${k.tag}:${tableOf(k.sql)}`, rows: 0, sql };
        e.rows += rows;
        by.set(sql, e);
      }
      return [...by.values()].sort((a, b) => b.rows - a.rows).slice(0, limit);
    },
    stop() {
      sqlProto.exec = originalExec;
      for (const [name, original] of originalKv) storageProto[name] = original;
    },
  };
}
