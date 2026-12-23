/** #4282: which journal rows the prune deletes, and that its cost stays with the batch. */
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { pruneSweepReports, SWEEP_REPORT_PRUNE_BATCH, SWEEP_REPORT_RETENTION_DAYS } from '../src/sweep-report-prune.js';

const NOW = '2026-06-30T00:00:00.000Z';
const daysAgo = (days: number, ms = 0) => new Date(Date.parse(NOW) - days * 86_400_000 + ms).toISOString();

function journal() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE _substrat_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE _substrat_platform_requests (id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL)`);
  const insert = db.prepare('INSERT INTO _substrat_platform_requests VALUES (?, ?, ?, ?)');
  const scanned: number[] = [];
  return {
    add: (id: string, at: string, kind = 'sweep-runs', status = 'done') => void insert.run(id, kind, status, at),
    ids: () => (db.prepare('SELECT id FROM _substrat_platform_requests ORDER BY id').all() as { id: string }[]).map((r) => r.id),
    scanned,
    sql: {
      all: (q: string, ...p: (string | number | null)[]) => {
        const rows = db.prepare(q).all(...p) as Record<string, unknown>[];
        if (q.includes('_substrat_platform_requests')) scanned.push(rows.length);
        return rows;
      },
      run: (q: string, ...p: (string | number | null)[]) => void db.prepare(q).run(...p),
    },
  };
}

it('deletes only reports that landed and are past the retention', () => {
  const j = journal();
  j.add('a1', daysAgo(30));
  j.add('a2', daysAgo(30), 'sweep-runs', 'pending');
  j.add('a3', daysAgo(30), 'sweep-runs', 'failed');
  j.add('a4', daysAgo(30), 'send-email');
  j.add('a5', daysAgo(30), 'connector:x');
  j.add('b1', daysAgo(SWEEP_REPORT_RETENTION_DAYS, -1));
  j.add('b2', daysAgo(SWEEP_REPORT_RETENTION_DAYS));
  j.add('b3', NOW);
  expect(pruneSweepReports(j.sql, NOW)).toBe(2);
  expect(j.ids()).toEqual(['a2', 'a3', 'a4', 'a5', 'b2', 'b3']);
  expect(SWEEP_REPORT_RETENTION_DAYS).toBe(7);
  expect(SWEEP_REPORT_PRUNE_BATCH).toBe(500);
});

it('takes a backlog a batch at a time, and never looks at a row it kept twice', () => {
  const j = journal();
  for (let i = 0; i < 4; i++) j.add(`a${i}`, daysAgo(30), 'send-email');
  for (let i = 0; i < 4; i++) j.add(`b${i}`, daysAgo(20));
  j.add('c0', NOW);
  const gone = [1, 2, 3, 4].map(() => pruneSweepReports(j.sql, NOW, 3));
  expect(gone).toEqual([0, 2, 2, 0]);
  // The last walk starts at the first young row: nothing kept is read again.
  expect(j.scanned).toEqual([3, 3, 3, 1]);
  expect(j.ids()).toEqual(['a0', 'a1', 'a2', 'a3', 'c0']);
});
