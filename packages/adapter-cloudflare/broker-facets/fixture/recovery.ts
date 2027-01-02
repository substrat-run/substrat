/**
 * Point-in-time recovery for an object of this suite, which local workerd has none of: a bookmark is a copy of
 * the object's tables and key-value entries, and a recovery puts them back as the object is next constructed.
 * The object's alone. What Cloudflare's does to a facet's database is not documented, and this leaves it as it is.
 */
interface Copied {
  readonly made: { type: string; name: string; sql: string }[];
  readonly rows: Map<string, Record<string, SqlStorageValue>[]>;
  readonly kv: Map<string, unknown>;
}
interface Recoveries {
  points: Map<string, Copied>;
  /** By broker name: the bookmark its next construction puts back. */
  next: Map<string, string>;
  /** By broker name, where a test wants no bookmark read. */
  broken: Map<string, 'none' | 'fails' | 'hangs'>;
}
/** The suite and the objects share one isolate. */
export function recoveries(): Recoveries {
  const g = globalThis as unknown as Record<symbol, Recoveries | undefined>;
  return (g[Symbol.for('broker-facets.recoveries')] ??= { points: new Map(), next: new Map(), broken: new Map() });
}

const OWN = `sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'`;
const numbered = (sql: SqlStorage) => sql.exec(`SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'`).toArray().length > 0;

function copyOf({ sql, kv }: DurableObjectStorage): Copied {
  const made = sql.exec<{ type: string; name: string; sql: string }>(`SELECT type, name, sql FROM sqlite_master WHERE ${OWN}`).toArray();
  const tables = made.filter((m) => m.type === 'table').map((m) => m.name);
  if (numbered(sql)) tables.push('sqlite_sequence');
  return { made, rows: new Map(tables.map((t) => [t, sql.exec(`SELECT * FROM "${t}"`).toArray()])), kv: new Map(kv.list()) };
}

function putBack({ sql, kv }: DurableObjectStorage, copy: Copied): void {
  for (const t of sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND ${OWN}`).toArray()) sql.exec(`DROP TABLE "${t.name}"`);
  for (const [key] of [...kv.list()]) kv.delete(key);
  for (const m of copy.made) if (m.type === 'table') sql.exec(m.sql);
  if (numbered(sql)) sql.exec('DELETE FROM sqlite_sequence');
  for (const [table, rows] of copy.rows) {
    if (table === 'sqlite_sequence') sql.exec('DELETE FROM sqlite_sequence');
    for (const row of rows) {
      const cols = Object.keys(row);
      sql.exec(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...Object.values(row));
    }
  }
  // After the rows: a trigger would change them.
  for (const m of copy.made) if (m.type !== 'table') sql.exec(m.sql);
  for (const [key, value] of copy.kv) kv.put(key, value);
}

export function withRecovery(storage: DurableObjectStorage, name: string): void {
  const all = recoveries();
  const due = all.next.get(name);
  if (due !== undefined) {
    all.next.delete(name);
    storage.transactionSync(() => putBack(storage, all.points.get(due)!));
  }
  const define = (method: string, value: unknown) => Object.defineProperty(storage, method, { value, configurable: true });
  define('getCurrentBookmark', async () => {
    const broken = all.broken.get(name);
    if (broken === 'fails') throw new Error('no bookmark could be read');
    if (broken === 'hangs') return new Promise(() => undefined);
    if (broken === 'none') return undefined;
    const bookmark = `bm-${crypto.randomUUID()}`;
    all.points.set(bookmark, copyOf(storage));
    return bookmark;
  });
  define('onNextSessionRestoreBookmark', async (bookmark: string) => {
    if (!all.points.has(bookmark)) throw new Error('no such bookmark');
    all.next.set(name, bookmark);
    return bookmark;
  });
}
