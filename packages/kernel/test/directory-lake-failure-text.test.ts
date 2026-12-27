// `node:sqlite`, as directory-lake.test.ts: the kernel declares no better-sqlite3.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { DIRECTORY_LAKE_UNSHIPPED_TEXT } from '../src/directory-lake-projection.js';
import {
  DIRECTORY_LAKE_DDL,
  directoryLakeTriggerSql,
  ensureDirectoryLakeTriggers,
  readDirectoryLakeBackfill,
  readDirectoryOutbox,
  setDirectoryLakeCapture,
} from '../src/directory-lake.js';
import type { RedactionSql } from '../src/subject-redaction.js';

const NOW = '2026-12-26T10:00:00.000Z';
/** Text no row the lake gets may hold: it stands for what an upstream, a module or a person wrote. */
const TEXT = 'typed-by-someone';

/** The two failure logs, with the columns that matter here. */
function directory() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE _substrat_ops_failures (id TEXT PRIMARY KEY, actor TEXT NOT NULL, operation TEXT NOT NULL,
      tenant_id TEXT, scope_id TEXT, message TEXT NOT NULL, reference TEXT, code TEXT, fingerprint TEXT, at TEXT NOT NULL);
    CREATE TABLE _substrat_sweep_runs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, unit TEXT NOT NULL, outcome TEXT NOT NULL,
      tenant_id TEXT, scope_id TEXT, error TEXT, at TEXT NOT NULL);
    ${DIRECTORY_LAKE_DDL}
  `);
  const sql: RedactionSql = (q, params) => {
    const stmt = db.prepare(q);
    return stmt.columns().length > 0 ? stmt.all(...(params as (string | number | null)[])) : (stmt.run(...(params as (string | number | null)[])), []);
  };
  const failure = (id: string) =>
    sql(`INSERT INTO _substrat_ops_failures (id, actor, operation, tenant_id, scope_id, message, reference, code, fingerprint, at)
         VALUES (?, 'staff', 'deliver', 'T1', 'S1', ?, ?, 'upstream', 'fp1', ?)`, [id, `${TEXT} message`, `${TEXT} reference`, NOW]);
  const sweep = (id: string) =>
    sql(`INSERT INTO _substrat_sweep_runs (id, kind, unit, outcome, tenant_id, scope_id, error, at)
         VALUES (?, 'schedule', 'u1', 'failed', 'T1', 'S1', ?, ?)`, [id, `${TEXT} error`, NOW]);
  /** The outbox as the directory holds it, before anything is projected. */
  const queued = () => (sql(`SELECT dataset, row FROM _substrat_directory_outbox ORDER BY seq`, []) as { dataset: string; row: string }[]);
  /** Rows per table, to hold what one write adds. */
  const counts = () =>
    Object.fromEntries(
      (sql(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`, []) as { name: string }[]).map(({ name }) => [
        name,
        (sql(`SELECT count(*) AS n FROM "${name}"`, []) as { n: number }[])[0]!.n,
      ]),
    ) as Record<string, number>;
  const added = (before: Record<string, number>) => {
    const after = counts();
    return Object.fromEntries(Object.keys(after).filter((k) => after[k] !== before[k]).map((k) => [k, after[k]! - (before[k] ?? 0)]));
  };
  return { sql, failure, sweep, queued, counts, added };
}

/** The trigger a version from before #3481 step 5 builds: every column, the text included. */
function olderTrigger(d: ReturnType<typeof directory>, dataset: 'ops_failures' | 'sweep_runs') {
  for (const t of directoryLakeTriggerSql(d.sql, dataset)) {
    const text = DIRECTORY_LAKE_UNSHIPPED_TEXT[dataset].map((c) => `'${c}', NEW."${c}", `).join('');
    d.sql(`DROP TRIGGER "${t.name}"`, []);
    d.sql(t.sql.replace('json_object(', `json_object(${text}`), []);
  }
}

describe('the failure logs\' text stays in the directory (#3481 step 5)', () => {
  it('is never queued and never shipped, captured or backfilled, and the lake row says which columns it left out', () => {
    const d = directory();
    d.failure('F0');
    d.sweep('W0');
    setDirectoryLakeCapture(d.sql, ['ops_failures', 'sweep_runs'], NOW);

    // Budget: one row written is one outbox row, as before; the text only makes it smaller.
    let before = d.counts();
    d.failure('F1');
    expect(d.added(before)).toEqual({ _substrat_ops_failures: 1, _substrat_directory_outbox: 1 });
    before = d.counts();
    d.sweep('W1');
    expect(d.added(before)).toEqual({ _substrat_sweep_runs: 1, _substrat_directory_outbox: 1 });

    expect(d.queued().every((r) => !r.row.includes(TEXT))).toBe(true);
    const shipped = [
      ...readDirectoryOutbox(d.sql, 10),
      ...readDirectoryLakeBackfill(d.sql, 'ops_failures', 0, 10).rows,
      ...readDirectoryLakeBackfill(d.sql, 'sweep_runs', 0, 10).rows,
    ];
    expect(shipped.map((r) => r.rowKey).sort()).toEqual(['F0', 'F1', 'W0', 'W1']);
    for (const r of shipped) expect(r.row).not.toContain(TEXT);
    const failure = JSON.parse(shipped.find((r) => r.rowKey === 'F1')!.row);
    expect(failure).toEqual({
      id: 'F1', actor: 'staff', operation: 'deliver', tenant_id: 'T1', scope_id: 'S1', code: 'upstream', fingerprint: 'fp1', at: NOW,
      _lake: { projection: 1, dropped: ['message', 'reference'] },
    });
    expect(JSON.parse(shipped.find((r) => r.rowKey === 'W1')!.row)._lake).toEqual({ projection: 1, dropped: ['error'] });
  });

  it('ships without the text a row an older trigger queued, and the reconcile builds whichever trigger the running version needs', () => {
    const d = directory();
    setDirectoryLakeCapture(d.sql, ['ops_failures', 'sweep_runs'], NOW);
    // A rollback: the version before this change rebuilds its own triggers, and queues the text.
    olderTrigger(d, 'ops_failures');
    olderTrigger(d, 'sweep_runs');
    d.failure('F1');
    d.sweep('W1');
    expect(d.queued().filter((r) => r.row.includes(TEXT))).toHaveLength(2);
    // The text never leaves: the read the shipper goes through drops it from what is already queued.
    for (const r of readDirectoryOutbox(d.sql, 10)) expect(r.row).not.toContain(TEXT);

    // Forward again: the reconcile finds the triggers differ and rebuilds them (insert and update, both logs).
    expect(ensureDirectoryLakeTriggers(d.sql)).toBe(4);
    expect(ensureDirectoryLakeTriggers(d.sql)).toBe(0);
    d.failure('F2');
    expect(d.queued().at(-1)!.row).not.toContain(TEXT);
  });

  it('an erasure\'s rewrite still queues one version of the row, without the text, so it supersedes an older copy', () => {
    const d = directory();
    setDirectoryLakeCapture(d.sql, ['ops_failures', 'sweep_runs'], NOW);
    d.failure('F1');
    d.sweep('W1');
    const before = d.counts();
    d.sql(`UPDATE _substrat_ops_failures SET message = 'redacted' WHERE id = 'F1'`, []);
    d.sql(`UPDATE _substrat_sweep_runs SET error = 'redacted' WHERE id = 'W1'`, []);
    expect(d.added(before)).toEqual({ _substrat_directory_outbox: 2 });
    const rows = readDirectoryOutbox(d.sql, 10).slice(-2);
    expect(rows.map((r) => r.rowKey)).toEqual(['F1', 'W1']);
    for (const r of rows) expect(r.row).not.toContain('redacted');
  });
});
