import type { SwitchSql } from './system-switch.js';

/** What of an intent's row its settle wrote, the payload included: a settle clears the message a mail carried. */
const SETTLED_COLUMNS = ['payload', 'status', 'attempts', 'last_error', 'last_failure', 'result', 'settled_at', 'mail_due'] as const;

/** An intent a dump brings back as waiting, that the store being replaced has settled. */
export interface KeptIntentOutcome {
  id: string;
  /** Its values for `SETTLED_COLUMNS`. */
  settled: (string | number | null)[];
}

/**
 * The outcomes a restore in place keeps. A backup taken while a platform intent waited brings it back as
 * waiting, and the platform would run it again: a second mail, a second call, an older setting put back over a
 * newer one. The store the load replaces knows which of them ran, so it is asked, for every kind alike.
 *
 * Read before the load drops anything, and written after its rows are in (`keepIntentOutcomes`), in the load's
 * own transaction. An intent that waits in both is left to run. One the store does not know runs as well: the
 * store was empty, or an older backup was loaded into it since.
 *
 * Only for a load into the store's own scope: a copy settles what it brings (`settleCopiedWork`).
 */
export function keptIntentOutcomes(sql: SwitchSql, dumped: { columns: readonly string[]; rows: Iterable<readonly unknown[]> } | undefined): KeptIntentOutcome[] {
  if (!dumped || sql.all(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_substrat_platform_requests'`).length === 0) return [];
  const [id, status] = [dumped.columns.indexOf('id'), dumped.columns.indexOf('status')];
  const kept: KeptIntentOutcome[] = [];
  for (const row of dumped.rows) {
    if (row[status] !== 'pending' || typeof row[id] !== 'string') continue;
    const held = sql.all(`SELECT ${SETTLED_COLUMNS.join(', ')} FROM _substrat_platform_requests WHERE id = ? AND status != 'pending'`, row[id])[0];
    if (held) kept.push({ id: row[id], settled: SETTLED_COLUMNS.map((c) => held[c] as string | number | null) });
  }
  return kept;
}

/** Write them over the rows the load brought. */
export function keepIntentOutcomes(sql: SwitchSql, kept: readonly KeptIntentOutcome[]): void {
  for (const { id, settled } of kept) {
    sql.run(`UPDATE _substrat_platform_requests SET ${SETTLED_COLUMNS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...settled, id);
  }
}
