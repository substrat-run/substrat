/**
 * The attempt store of `@substrat-run/imap-server`'s login limits, kept in the SQLite of one Durable
 * Object: every connection's wrong passwords are counted in one place, and a count survives the object
 * sleeping. The same rules as the package's `MemoryAttemptStore`, which `checkAttemptStore` holds this
 * to. `add` makes no await between its reads and its writes, so one call is atomic per object.
 */
import type { AttemptChange, AttemptRow, AttemptStore } from '@substrat-run/imap-server';

/** What this needs of a SQLite: a Durable Object's `ctx.storage.sql`, or a node adapter in a test. */
type Value = string | number | null | ArrayBuffer;
export interface Sql {
  exec<T extends Record<string, Value>>(query: string, ...bindings: any[]): { toArray(): T[] };
}

type Row = { key: string; score: number; at: number; known_until: number; holds: string; expires_at: number };

export function migrateAttempts(sql: Sql): void {
  sql.exec('CREATE TABLE IF NOT EXISTS attempts (key TEXT PRIMARY KEY, score REAL NOT NULL, at INTEGER NOT NULL, known_until INTEGER NOT NULL, holds TEXT NOT NULL, expires_at INTEGER NOT NULL)');
  sql.exec('CREATE INDEX IF NOT EXISTS attempts_expires ON attempts (expires_at)');
}

export class SqlAttemptStore implements AttemptStore {
  constructor(private readonly sql: Sql) {}

  async add(changes: readonly AttemptChange[], now: number): Promise<(AttemptRow | null)[]> {
    return this.addSync(changes, now);
  }

  addSync(changes: readonly AttemptChange[], now: number): (AttemptRow | null)[] {
    return changes.map((c) => {
      const was = this.sql.exec<Row>('SELECT key, score, at, known_until, holds, expires_at FROM attempts WHERE key = ?', c.key).toArray()[0];
      const decayed = was ? Math.max(0, was.score - Math.max(0, now - was.at) / c.decayMs) : 0;
      const held = new Map<string, number>(Object.entries(was ? (JSON.parse(was.holds) as Record<string, number>) : {}).filter(([, until]) => until > now));
      const knownUntil = was && was.known_until > now ? was.known_until : 0;
      const present = decayed > 0 || knownUntil > 0 || held.size > 0;
      if (!present && !c.create) {
        if (was) this.sql.exec('DELETE FROM attempts WHERE key = ?', c.key);
        return null;
      }
      const score = Math.min(c.ceiling, Math.max(0, (c.reset ? 0 : decayed) + c.add));
      if (c.release !== undefined) held.delete(c.release);
      const granted = c.hold !== undefined && held.size < c.hold.max && score + held.size <= c.hold.atMost;
      const writes = c.add !== 0 || c.reset === true || c.markMs !== undefined || c.release !== undefined || granted || (!present && c.hold === undefined);
      if (!writes) return present ? { score, known: knownUntil > 0, held: false, holds: held.size } : null;
      if (granted) held.set(c.hold!.id, now + c.hold!.ttlMs);
      const marked = c.markMs !== undefined ? now + c.markMs : knownUntil;
      const expiresAt = Math.max(now + score * c.decayMs, marked, ...held.values());
      if (expiresAt > now) {
        this.sql.exec(
          'INSERT OR REPLACE INTO attempts (key, score, at, known_until, holds, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
          c.key,
          score,
          now,
          marked,
          JSON.stringify(Object.fromEntries(held)),
          Math.ceil(expiresAt),
        );
      } else this.sql.exec('DELETE FROM attempts WHERE key = ?', c.key);
      return { score, known: marked > now, held: granted, holds: held.size };
    });
  }

  /** Forgets up to `max` rows whose time has passed, so a name tried once is not kept for ever. Answers how many. */
  sweep(now: number, max = 1000): number {
    const keys = this.sql.exec<{ key: string }>('SELECT key FROM attempts WHERE expires_at <= ? LIMIT ?', now, max).toArray();
    for (const { key } of keys) this.sql.exec('DELETE FROM attempts WHERE key = ?', key);
    return keys.length;
  }

  /** Whether any row is left. */
  any(): boolean {
    return this.sql.exec<{ x: number }>('SELECT 1 AS x FROM attempts LIMIT 1').toArray().length > 0;
  }
}
