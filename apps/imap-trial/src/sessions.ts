/** The sessions open, kept in the SQLite of the trial's one object. A place runs out unless its session renews it. */
import type { Sql } from './sql-attempts.js';

export function migrateSessions(sql: Sql): void {
  sql.exec('CREATE TABLE IF NOT EXISTS sessions (connection TEXT PRIMARY KEY, account TEXT NOT NULL, expires_at INTEGER NOT NULL)');
}

export class SqlSessions {
  constructor(private readonly sql: Sql) {}

  /** Takes a place for `connection` unless `max` are held; one already held is renewed. */
  claim(account: string, connection: string, max: number, now: number, ttlMs: number): boolean {
    this.sql.exec('DELETE FROM sessions WHERE expires_at <= ?', now);
    const mine = this.sql.exec('SELECT 1 AS x FROM sessions WHERE connection = ?', connection).toArray().length > 0;
    const held = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM sessions').toArray()[0]!.n;
    if (!mine && held >= max) return false;
    this.sql.exec('INSERT OR REPLACE INTO sessions (connection, account, expires_at) VALUES (?, ?, ?)', connection, account, now + ttlMs);
    return true;
  }

  /** Renews a held place; false when there is none (it ran out, or was never taken). */
  touch(connection: string, now: number, ttlMs: number): boolean {
    const live = this.sql.exec('SELECT 1 AS x FROM sessions WHERE connection = ? AND expires_at > ?', connection, now).toArray().length > 0;
    if (live) this.sql.exec('UPDATE sessions SET expires_at = ? WHERE connection = ?', now + ttlMs, connection);
    return live;
  }

  release(connection: string): void {
    this.sql.exec('DELETE FROM sessions WHERE connection = ?', connection);
  }

  open(now: number): number {
    return this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?', now).toArray()[0]!.n;
  }

  /** Forgets the places that have run out; answers whether any are left. */
  sweep(now: number): boolean {
    this.sql.exec('DELETE FROM sessions WHERE expires_at <= ?', now);
    return this.sql.exec('SELECT 1 AS x FROM sessions LIMIT 1').toArray().length > 0;
  }
}
