import type { SqlExec } from './introspect.js';
import { partitionCount } from './partition-switch.js';

/**
 * When this issuer last deleted a person, and since when it has recorded that: two times in `config`,
 * and nothing about anybody. A reader may say "nobody was deleted after T" only when both are before
 * T; with no `RECORDED_SINCE` it cannot say it for any T.
 *
 * The mark is a trigger on `user`, so it is written in the statement that deletes the row, whichever
 * door ran it (the console, SCIM, a merge of two accounts, an unfinished GitHub sign-up), and a mark
 * that cannot be written fails the deletion. It is in the database and not in the code, so a build
 * from before this one, served again, still writes it. What such a build could do is build `user`
 * anew, which drops the trigger: the next start here finds it missing and `RECORDED_SINCE` starts over.
 *
 * ISO 8601 text, and shown in a read of the table (`introspect.ts`), where the rest of `config` is not.
 *
 * An issuer whose people are in partitions deletes them from other objects, so it records nothing.
 */
export const RECORDED_SINCE = 'erasures_recorded_since';
export const LAST_ERASED_AT = 'last_erased_at';

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
const NAME = 'user_erased_mark';
/** Compared with what SQLite kept, word for word, the table it is on included: any other is replaced, and recording starts over. */
const TRIGGER = `CREATE TRIGGER ${NAME} AFTER DELETE ON user BEGIN
  INSERT INTO config (key, value) VALUES ('${LAST_ERASED_AT}', ${NOW}) ON CONFLICT (key) DO UPDATE SET value = excluded.value;
END`;

/**
 * Run at every start, after the DDL, and when partitions are switched on. `RECORDED_SINCE` goes first
 * and is written last, so where this stops halfway the issuer claims no record. It may throw: a start
 * goes on without it (`auth-do.ts`), and the next one tries again.
 *
 * To take the mark away: `DROP TRIGGER IF EXISTS user_erased_mark`, by a build that no longer calls this.
 */
export function recordErasures(sql: SqlExec): void {
  if (partitionCount(sql) !== undefined) {
    sql.exec('DELETE FROM config WHERE key = ?', RECORDED_SINCE);
    return;
  }
  const [kept] = sql.exec("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?", NAME).toArray();
  if (kept?.sql === TRIGGER && sql.exec('SELECT 1 FROM config WHERE key = ?', RECORDED_SINCE).toArray().length) return;
  sql.exec('DELETE FROM config WHERE key = ?', RECORDED_SINCE);
  sql.exec(`DROP TRIGGER IF EXISTS ${NAME}`);
  sql.exec(TRIGGER);
  sql.exec(`INSERT INTO config (key, value) VALUES (?, ${NOW})`, RECORDED_SINCE);
}
