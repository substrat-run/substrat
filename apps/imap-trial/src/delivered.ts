/**
 * The five settings as the platform delivers them (`/internal/configure`, the Env tab), kept per scope in the SQLite
 * of the trial's one object. One script serves every install, so a setting belongs to the install it was given to
 * and never to the script's environment. A value left empty takes the setting away; a key the app does not declare
 * is not kept.
 */
import { SETTING } from './settings.js';
import type { Sql } from './sql-attempts.js';

const DECLARED: ReadonlySet<string> = new Set(Object.values(SETTING));

export function migrateDelivered(sql: Sql): void {
  sql.exec('CREATE TABLE IF NOT EXISTS delivered (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key))');
}

export class SqlDelivered {
  constructor(private readonly sql: Sql) {}

  /** Applies the entries for `scope`; answers how many it kept or took away. */
  apply(scope: string, entries: readonly { key: string; value: string }[]): number {
    let n = 0;
    for (const { key, value } of entries) {
      if (!DECLARED.has(key)) continue;
      if (value.trim() === '') this.sql.exec('DELETE FROM delivered WHERE scope = ? AND key = ?', scope, key);
      else this.sql.exec('INSERT OR REPLACE INTO delivered (scope, key, value) VALUES (?, ?, ?)', scope, key, value);
      n++;
    }
    return n;
  }

  of(scope: string): Record<string, string> {
    return Object.fromEntries(this.sql.exec<{ key: string; value: string }>('SELECT key, value FROM delivered WHERE scope = ?', scope).toArray().map((r) => [r.key, r.value]));
  }
}
