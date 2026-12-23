import { SWEEP_RUNS_KIND } from '@substrat-run/contracts';
import type { SwitchSql } from './system-switch.js';
import { ulidFloor } from './ulid.js';

/**
 * Retention for the platform's own reports in a scope's intent journal (#4282).
 *
 * A pass with no control plane in reach reports its schedule and freshness outcomes as a `sweep-runs`
 * intent, one per run of the scope's work: thousands a day on a busy app. The drain lands each entry in
 * the directory's sweep runs, which is where they are read and has a retention of its own
 * (`SWEEP_RUN_RETENTION_DAYS`). What stays in the scope once the report settled `done` is a copy.
 *
 * Only those rows go. A pending report is still owed; a `failed` one is the only record of why it did
 * not land; and every other kind is a request somebody made (a mail, a connector delivery, an app's own
 * ask), which the journal keeps on purpose (platform-intents.md).
 */
export const SWEEP_REPORT_RETENTION_DAYS = 7;

/** Journal rows one prune looks at, and so deletes, at most. */
export const SWEEP_REPORT_PRUNE_BATCH = 500;

/**
 * The `_substrat_meta` key holding the id the prune has looked through. Rows it keeps are stepped past
 * once, so its cost does not grow with them and it needs no index of its own. It travels in a dump with
 * the journal it describes.
 */
export const SWEEP_REPORTS_PRUNED_KEY = 'sweep_reports_pruned_through';

/**
 * Delete one bounded batch of landed reports older than the retention, oldest first, and answer how many
 * went. Run it in a transaction, so the rows and the cursor move together. Three statements at most, by
 * primary key. The walk ends where ids minted inside the retention begin, in the query itself: with no
 * backlog left it reads what has just aged out, never a batch of the days it keeps. So the newest row,
 * which the intent mint and the scope's wake read, is never reached either.
 *
 * A report still pending when the walk passes it is kept for good, even if it lands later: the sweeper
 * holds at most `MAX_PENDING_SWEEP_RUNS` of them, and stopping there would let one stuck report hold
 * back every other.
 */
export function pruneSweepReports(sql: SwitchSql, now: string, batch: number = SWEEP_REPORT_PRUNE_BATCH): number {
  const before = new Date(Date.parse(now) - SWEEP_REPORT_RETENTION_DAYS * 24 * 60 * 60_000).toISOString();
  const cursor = sql.all('SELECT value FROM _substrat_meta WHERE key = ?', SWEEP_REPORTS_PRUNED_KEY)[0]?.value;
  const from = typeof cursor === 'string' ? cursor : '';
  const scanned = sql.all(
    'SELECT id, kind, status, requested_at FROM _substrat_platform_requests WHERE id > ? AND id < ? ORDER BY id LIMIT ?',
    from,
    ulidFloor(Date.parse(before)),
    batch,
  );
  // An id can be older than its row says (an imported one), so the row's own time is asked as well.
  const young = scanned.findIndex((r) => String(r.requested_at) >= before);
  const old = young === -1 ? scanned : scanned.slice(0, young);
  if (old.length === 0) return 0;
  const through = String(old[old.length - 1]!.id);
  const landed = old.filter((r) => r.kind === SWEEP_RUNS_KIND && r.status === 'done').length;
  // By the id range just walked, never by a list of ids: `DELETE … IN (SELECT …)` is a shape SQLite may
  // plan as a scan of the table (#4958), and a range on the primary key is not.
  if (landed > 0) {
    sql.run(
      `DELETE FROM _substrat_platform_requests WHERE id > ? AND id <= ? AND kind = ? AND status = 'done'`,
      from,
      through,
      SWEEP_RUNS_KIND,
    );
  }
  sql.run(
    'INSERT INTO _substrat_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    SWEEP_REPORTS_PRUNED_KEY,
    through,
  );
  return landed;
}
