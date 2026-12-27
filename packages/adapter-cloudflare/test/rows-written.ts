/**
 * Rows written (and read), per table and per kind of object, as a Durable Object counts them: the SQL cursor's
 * `rowsWritten` (index entries and the rows a trigger writes included), plus one per key a
 * `storage.put`/`delete` writes into the object's key-value table (`_cf_KV`).
 *
 * Harness code for workerd suites. `countRowsWritten()` patches `SqlStorage.prototype.exec` and the
 * storage's `put`/`delete` once in the test isolate, which every Durable Object of the main worker
 * shares, so it counts every object the code under test reaches, including ones it creates, without
 * naming them. A statement's rows go to the table it writes (`INSERT INTO t`, `UPDATE t`, `DELETE FROM
 * t`, `REPLACE INTO t`), so a trigger's rows are counted under the table whose write fired it: the
 * report marks such a table with the triggers on it. Each object is classified once, by `kindOf`, from
 * the tables it holds.
 *
 *   const rows = countRowsWritten();
 *   await doTheThing();
 *   const report = rows.take(); // { 'directory directory_mirror_outbox': 3, … }, and the counts reset
 *   const read = rows.takeReads(); // { 'directory SELECT … FROM scopes WHERE …': { statements, rows }, … }
 *
 * Rows read are the cursor's `rowsRead`, per kind of object and per statement, its text with the
 * whitespace collapsed and the bound values left out, so a statement that scans can be found and its
 * plan asked for (`EXPLAIN QUERY PLAN` on the text `takeReads` keys it by).
 *
 * Shared with the control plane's suite, which imports it by path: one helper for every count.
 */

/** Which kind of directory object a SQL storage belongs to, from the tables it holds. */
export type ObjectKind = 'directory' | 'registry' | 'tenant-object' | 'install-index' | 'scope' | 'other';

const KINDS: [ObjectKind, string][] = [
  // The directory holds the dual-write's outbox; no split object does.
  ['directory', 'directory_mirror_outbox'],
  ['install-index', '_install_index_tenants'],
  ['registry', '_substrat_registry_tenants'],
  // A tenant object holds the mirror's applied versions, and no registry projection.
  ['tenant-object', 'directory_mirror_rows'],
  ['scope', '_substrat_outbox'],
];

export interface RowsWritten {
  /** The counts since the last `take` (or since counting began), keyed `<kind> <table>`, and reset. */
  take(): Record<string, number>;
  /** The same, without resetting. */
  peek(): Record<string, number>;
  /** Rows read since the last `takeReads`, keyed `<kind> <statement>`, with how many times it ran; and reset. */
  takeReads(): Record<string, { statements: number; rows: number }>;
  /** The triggers that write when `table` is written, by kind: what a count under it includes. */
  triggersOn(): Record<string, string[]>;
}

interface State {
  counts: Map<string, number>;
  /** Write cursors not yet read: a write's rows are final once its cursor is done, which a caller may still be iterating. */
  open: { key: string | null; readKey: string; cursor: SqlStorageCursor<Record<string, SqlStorageValue>> }[];
  reads: Map<string, { statements: number; rows: number }>;
  kinds: WeakMap<object, ObjectKind>;
  triggers: Map<string, Set<string>>;
}

const KEY = Symbol.for('substrat.rowsWritten');

const TARGET = /^\s*(?:WITH\b[\s\S]*?\)\s*)?(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`[]?([A-Za-z0-9_]+)/i;

/** A statement as a read count keys it: whitespace collapsed. */
export const statementOf = (query: string): string => query.replace(/\s+/g, ' ').trim();

/** The table a statement writes, or null for a read or DDL. */
export function writeTargetOf(statement: string): string | null {
  return TARGET.exec(statement)?.[1] ?? null;
}

function kindOf(state: State, sql: SqlStorage, exec: SqlStorage['exec']): ObjectKind {
  let kind = state.kinds.get(sql);
  if (kind) return kind;
  const names = new Set(
    (exec.call(sql, `SELECT name FROM sqlite_master WHERE type = 'table'`).toArray() as { name: string }[]).map((r) => r.name),
  );
  kind = KINDS.find(([, table]) => names.has(table))?.[0] ?? 'other';
  // Not cached while the object has no tables yet: its first DDL decides.
  if (names.size > 0) state.kinds.set(sql, kind);
  return kind;
}

/** Start counting (once per isolate; a second call returns the same counter). */
export function countRowsWritten(): RowsWritten {
  const g = globalThis as unknown as Record<symbol, State | undefined>;
  let state = g[KEY];
  if (!state) {
    state = { counts: new Map(), open: [], reads: new Map(), kinds: new WeakMap(), triggers: new Map() };
    g[KEY] = state;
    const s = state;
    const add = (key: string, n: number) => {
      if (n > 0) s.counts.set(key, (s.counts.get(key) ?? 0) + n);
    };
    // The prototype is reached from a live object: any storage in this isolate has the same one.
    const proto = Object.getPrototypeOf(probeSql()) as SqlStorage;
    const exec = proto.exec;
    proto.exec = function (this: SqlStorage, query: string, ...bindings: unknown[]) {
      const cursor = exec.call(this, query, ...bindings);
      const kind = kindOf(s, this, exec);
      const table = writeTargetOf(query);
      const key = table === null ? null : `${kind} ${table}`;
      if (key !== null && !s.triggers.has(key)) {
        const on = exec.call(this, `SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?`, table).toArray() as { name: string }[];
        s.triggers.set(key, new Set(on.map((t) => t.name)));
      }
      s.open.push({ key, readKey: `${kind} ${statementOf(query)}`, cursor });
      return cursor;
    } as SqlStorage['exec'];
    const storageProto = Object.getPrototypeOf(probeStorage()) as DurableObjectStorage;
    for (const method of ['put', 'delete'] as const) {
      const original = storageProto[method] as (...a: unknown[]) => unknown;
      (storageProto as unknown as Record<string, unknown>)[method] = function (this: DurableObjectStorage, ...a: unknown[]) {
        const first = a[0];
        const keys = typeof first === 'string' ? 1 : Array.isArray(first) ? first.length : first && typeof first === 'object' ? Object.keys(first).length : 0;
        add(`${kindOf(s, this.sql, exec)} _cf_KV`, keys);
        return original.apply(this, a);
      };
    }
    // `storage.kv` (the synchronous key-value API) writes the same `_cf_KV` table and bills the same rows. The kv
    // object does not name its storage, so the storage's `kv` getter notes which one handed it out.
    const owners = new WeakMap<object, DurableObjectStorage>();
    const kvGetter = Object.getOwnPropertyDescriptor(storageProto, 'kv');
    if (kvGetter?.get) {
      const get = kvGetter.get;
      Object.defineProperty(storageProto, 'kv', {
        ...kvGetter,
        get(this: DurableObjectStorage) {
          const kv = get.call(this) as object;
          owners.set(kv, this);
          return kv;
        },
      });
    }
    const kvProto = Object.getPrototypeOf(probeStorage().kv) as { put: (...a: unknown[]) => unknown; delete: (...a: unknown[]) => unknown };
    for (const method of ['put', 'delete'] as const) {
      const original = kvProto[method];
      kvProto[method] = function (this: object, ...a: unknown[]) {
        const owner = owners.get(this);
        add(`${owner ? kindOf(s, owner.sql, exec) : 'other'} _cf_KV`, 1);
        return original.apply(this, a);
      };
    }
  }
  const s = state;
  const settle = () => {
    for (const { key, readKey, cursor } of s.open.splice(0)) {
      if (key !== null && cursor.rowsWritten > 0) s.counts.set(key, (s.counts.get(key) ?? 0) + cursor.rowsWritten);
      const r = s.reads.get(readKey) ?? s.reads.set(readKey, { statements: 0, rows: 0 }).get(readKey)!;
      r.statements += 1;
      r.rows += cursor.rowsRead;
    }
  };
  const snapshot = () => {
    settle();
    return Object.fromEntries([...s.counts].sort(([a], [b]) => a.localeCompare(b)));
  };
  return {
    take() {
      const out = snapshot();
      s.counts.clear();
      return out;
    },
    // A cursor still open when its rows are taken is settled with what it had written then.
    peek: snapshot,
    takeReads() {
      settle();
      const out = Object.fromEntries([...s.reads].sort(([, a], [, b]) => b.rows - a.rows));
      s.reads.clear();
      return out;
    },
    triggersOn() {
      return Object.fromEntries([...s.triggers].filter(([, t]) => t.size > 0).map(([k, t]) => [k, [...t].sort()]));
    },
  };
}

/** A storage to reach the prototypes from: handed in by `useStorage`, from a `runInDurableObject` callback. */
let probe: DurableObjectStorage | null = null;
export function useStorage(storage: DurableObjectStorage): void {
  probe ??= storage;
}
const probeStorage = (): DurableObjectStorage => {
  if (!probe) throw new Error('rows written: call useStorage(state.storage) from inside an object first');
  return probe;
};
const probeSql = (): SqlStorage => probeStorage().sql;

/** Sum a report by object kind, or by table across kinds. */
export function totalOf(report: Record<string, number>, by: 'kind' | 'table' = 'kind'): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, n] of Object.entries(report)) {
    const [kind, table] = key.split(' ') as [string, string];
    const k = by === 'kind' ? kind : table;
    out[k] = (out[k] ?? 0) + n;
  }
  return out;
}
